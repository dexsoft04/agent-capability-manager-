import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { validateAssemblyLayer, mergeAssembly, mergeAssemblyLayers, mergeLaunchVariables, orderedEnvNames, selectedEnvLayers, capabilityDescriptions } from './assembly.mjs';
import { launchDeclarations, launchKeyHelper, launchVariableView, overlayLaunchVariables,
  readLaunchDevice, readLaunchPolicy } from './program-launch.mjs';
import { AcmError, configDescription, defaultDevicePath, defaultPolicyPath, isId, isLocalPath, parseUserToml,
  readUserConfig, resolveSelection, validateDevice } from './config.mjs';
import { pythonCommand } from './host.mjs';
import { publishImport, replace, undoImport, withDeviceLock } from './portable-batch.mjs';
import { bytesOf, capture, fail, fingerprint, maxBytes, maxFiles, physicalDirectory,
  packageDefinition, readLocalFile, readSkill, readTomlFile, isBoundAsset, resourcePath, resourceSnapshot, safeMember, stat,
  validatePackage, validatePayload } from './portable-files.mjs';
import { hookDefinition } from './portable-hook.mjs';
import { assetKey, boundedReader, contains, entrypoint, hasExecutable, inspectBoundAsset, loadLocations, resolveAsset } from './portable-assets.mjs';
import { readSkillSummary, skillSummary } from './skill-summary.mjs';
import { libraryOrigin } from './assembly-size.mjs';
import { codexOriginSkills } from './native-discovery.mjs';
import { dotenvReferences, projectLaunchSelection } from './project-env.mjs';
import { executable, probeVersion } from './adapters.mjs';
import { assemblyAssets, prepare } from './plan.mjs';
import { codexProjectionIssue } from './run.mjs';
import { prepareNativeSession, managedPiDevice } from './session-assembly.mjs';
import { prepareManagedHooks, selectManagedHooks } from './managed-hooks.mjs';

const minimalCommon = { '': { data: Buffer.from('version = 2\n').toString('base64'), executable: false } };
const limitZip = maxBytes + 1024 * 1024;
const kinds = ['rules', 'instructions', 'skills', 'workflows', 'subagents', 'mcp', 'hooks'];
const zipTool = fileURLToPath(new URL('./acm-zip.py', import.meta.url));

function directories() {
  const home = physicalDirectory(process.platform === 'win32' ? process.env.USERPROFILE : process.env.HOME);
  fail(stat(home)?.isDirectory(), 'Expected an existing local home.');
  const agents = physicalDirectory(path.join(home, '.agents'), { windThroughRootLink: true });
  const control = process.env.ACM_CONFIG_DIR ? physicalDirectory(path.dirname(defaultPolicyPath())) :
    physicalDirectory(path.join(agents, 'acm'), { windThroughRootLink: true });
  const skills = path.join(agents, 'skills');
  const stateRoot = process.env.XDG_STATE_HOME || path.join(home, '.local', 'state');
  const state = physicalDirectory(path.join(physicalDirectory(stateRoot), 'acm'));
  const native = [path.join(home, '.codex'), process.env.CODEX_HOME].filter(root => root && isLocalPath(root, process.platform))
    .flatMap(root => [root, ...(stat(root) ? [fs.realpathSync(root)] : [])]);
  fail([control, skills, state].every((root, index, roots) =>
    roots.every((other, j) => index === j || !contains(other, root)) &&
    native.every(other => !contains(other, root) && !contains(root, other))), 'ACM locations overlap native state or each other.');
  return { home, agents, control, profiles: physicalDirectory(path.join(control, 'profiles')), skills, state, native };
}

function browseSource(source) {
  const assets = physicalDirectory(path.resolve(source));
  const control = physicalDirectory(path.join(assets, 'acm'));
  return { control, profiles: physicalDirectory(path.join(control, 'profiles')), assets };
}

function commonLayer(files, forTransfer = true) {
  const { description, ...data } = parseUserToml(bytesOf(files['']), 'Common config');
  validateAssemblyLayer(data, 'Common config', true);
  fail(!forTransfer || (!data.hooks?.codex_accounts && !Object.values(data.hooks?.managed ?? {}).some(ids => ids.length)),
    'Managed Hooks require device-bound assets and approvals.', 'PORTABLE_CONFIG');
  fail(!forTransfer || !data.rules || path.posix.basename(data.rules.file) === 'AGENTS.md',
    'Common rules must reference a complete AGENTS.md file.', 'PORTABLE_CONFIG');
  return data;
}

function profileLayer(files, name, forTransfer = true) {
  const { description, ...layer } = parseUserToml(bytesOf(files['']), 'Profile ' + name);
  const validDescription = configDescription(description);
  fail(!forTransfer || description === undefined || validDescription,
    'Profile description must be a short line of printable text.', 'PORTABLE_CONFIG');
  validateAssemblyLayer(layer, name);
  fail(!forTransfer || !Object.values(layer.hooks?.managed ?? {}).some(ids => ids.length),
    'Managed Hooks require device-bound assets and approvals.', 'PORTABLE_CONFIG');
  const rule = layer.rules?.file && path.posix.basename(layer.rules.file);
  fail(!forTransfer || !rule || rule === `AGENTS.${name}.md`, `Env rules must reference the complete AGENTS.${name}.md file for transfer.`, 'PORTABLE_CONFIG');
  return { layer, description: validDescription };
}

function entries(assembly) {
  return Object.fromEntries(kinds.map(kind => [kind, ['rules', 'instructions'].includes(kind)
    ? (assembly[kind] ? [assembly[kind]] : []) : kind === 'hooks' ? assembly.hooks.selection ?? [] : assembly[kind]]));
}

function references(assembly) {
  return Object.entries(entries(assembly)).flatMap(([kind, rows]) => rows
    .filter(row => row.mode !== 'disabled').map(row => ({ kind, name: row.id ?? row.file })));
}

function required(common, profile) {
  mergeLaunchVariables(common, profile);
  return references(mergeAssembly(common, profile));
}

const envMap = rows => Object.fromEntries(rows.filter(row => row.layer).map(row => [row.name, row.layer]));

function activeProfiles(dir, browseCommon) {
  if (!stat(dir.profiles)) return [];
  const names = fs.readdirSync(dir.profiles).filter(file => file.endsWith('.toml') && isId(file.slice(0, -5)));
  fail(names.length <= 64, 'Too many local profiles.');
  const profiles = names.sort().map(file => {
    const name = file.slice(0, -5);
    const snapshot = resourceSnapshot(dir, 'profile', name);
    try {
      const selected = profileLayer(snapshot.files, name, !browseCommon);
      return { name, files: snapshot.files, ...selected };
    }
    catch (error) { return { name, invalid: true, ...(error instanceof AcmError && { detail: error.message }) }; }
  });
  const acmProfiles = envMap(profiles);
  for (const row of profiles) {
    if (row.invalid) continue;
    try {
      orderedEnvNames(acmProfiles, [row.name]);
      if (browseCommon) launchDeclarations({ ...browseCommon, acmProfiles }, row.name);
    } catch (error) {
      row.invalid = true;
      if (error instanceof AcmError) row.detail = error.message;
    }
  }
  return profiles;
}

function commonSnapshot(dir, forTransfer = true) {
  const files = capture(dir, 'common', 'common');
  return { files, layer: commonLayer(files ?? minimalCommon, forTransfer) };
}

const readPlan = (dir, offered = new Map()) => boundedReader(({ kind, name }) =>
  offered.get(assetKey({ kind, name })) ?? resourceSnapshot(dir, kind, name));

function availability(references, read, checkExecutable = true) {
  const missing = [], resources = new Map();
  for (const ref of references) {
    const result = resolveAsset(ref, read, { checkExecutable });
    missing.push(...result.missing);
    for (const [key, resource] of result.resources) resources.set(key, resource);
  }
  return { missing, resources };
}

function localAssetIssue(dir, ref, ambient) {
  const { kind, name } = ref;
  const entry = entrypoint(ref);
  const root = kind === 'skills' ? dir.skills : dir.roots[kind];
  if (!root) return { ...ref, reason: 'missing' };
  const member = kind === 'skills' ? 'SKILL.md' : kind === 'hooks' ? hookDefinition : '';
  const file = path.join(root, entry.name, member);
  try {
    if (!fs.statSync(file).isFile()) return { ...ref, reason: 'missing' };
    fs.accessSync(file, fs.constants.R_OK);
    if (kind === 'mcp') {
      const { mcp_servers } = readUserConfig(file, 'MCP definition');
      const server = Object.hasOwn(mcp_servers ?? {}, name) ? mcp_servers[name] : null;
      if (!server?.command && !server?.url) return { ...ref, reason: 'invalid-definition', file: entry.name };
      if (server.command && !hasExecutable(server.command, ambient)) {
        return { ...ref, reason: 'missing-mcp-executable', file: entry.name, detail: path.basename(server.command) };
      }
    }
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) return { ...ref, reason: 'missing' };
    return { ...ref, reason: 'unreadable', ...(error instanceof AcmError && { detail: error.message }) };
  }
}

function checkEngine(name, requestedEngine, policyPath, ambient) {
  const devicePath = defaultDevicePath(policyPath);
  const devicePresent = stat(devicePath);
  let configured;
  if (devicePresent) {
    try { configured = readLaunchDevice(devicePath, 'DEVICE_REQUIRED'); }
    catch (error) {
      if (requestedEngine || ['codex', 'pi', 'claude'].some(engine => hasExecutable(engine, ambient))) throw error;
    }
  }
  const engine = requestedEngine ?? ['codex', 'pi', 'claude'].find(engine =>
    configured?.engines?.[engine]?.executable || hasExecutable(engine, ambient));
  if (!engine) return;
  const { policy } = readLaunchPolicy(name, policyPath);
  const context = { engine, workspace: process.cwd(), acmProfile: name };
  const device = validateDevice(configured ?? { version: 1, platform: process.platform }, policy);
  const target = engine === 'pi' ? managedPiDevice(device, ambient) : { device };
  executable(target.device, engine, ambient, { nativeCodex: process.platform === 'win32' && engine === 'codex', probe: false });
  const assembly = resolveSelection(policy, device, context).assembly;
  const managed = prepareManagedHooks(selectManagedHooks(assembly.hooks, engine, device, ambient).ids, {
    context, device, ambient, assets: assemblyAssets(device), version: () => probeVersion(target.device, engine, { ambient }).version,
  });
  const managedIssues = managed?.error ? [managed.error] : [];
  const managedVerified = managed?.view.status === 'ready';
  if (engine !== 'codex' && process.platform === 'linux') {
    const callerEnv = target.installRoot ? { ...ambient, PI_MANAGED_INSTALL_ROOT: target.installRoot } : ambient;
    return { issues: [...prepareNativeSession(policy, device, context, callerEnv).view.issues, ...managedIssues], hooksVerified: managedVerified };
  }
  const missingPrograms = [];
  const { view } = prepare(policy, device, context, { ambient,
    inspectNativeSources: false, checkNativeMcp: (id, command) => {
      if (!hasExecutable(command, ambient, context.workspace)) {
        missingPrograms.push({ kind: 'mcp', name: id, reason: 'missing-mcp-executable', detail: path.basename(command) });
      }
    } });
  const projection = engine === 'codex' && codexProjectionIssue(view.assembly, view.native?.selection);
  return { issues: [...view.issues, ...(!view.issues.length && projection ? [projection] : []), ...missingPrograms, ...managedIssues],
    hooksVerified: managedVerified || Boolean(view.native?.selection?.hooks?.bindings?.length) };
}

function checkProfile(dir, opts) {
  const { name } = opts;
  const profile = capture(dir, 'profile', name);
  fail(profile, `Unknown local ACM env: ${name}.`, 'PORTABLE_CONFIG');
  const common = commonSnapshot(dir, false).layer;
  const policy = { ...common, acmProfiles: envMap(activeProfiles(dir, common)) };
  const assembly = mergeAssemblyLayers(selectedEnvLayers(policy, [name]));
  const selection = references(assembly);
  const policyPath = defaultPolicyPath();
  const dotenv = projectLaunchSelection([name]).launchVariables;
  const variables = launchDeclarations(policy, name, dotenv);
  const ambient = overlayLaunchVariables(overlayLaunchVariables(process.env, variables), dotenv);
  const missing = [];
  let hooksVerified;
  try { launchKeyHelper(variables, policyPath); }
  catch (error) {
    if (!(error instanceof AcmError)) throw error;
    missing.push({ kind: 'launch.env', name, reason: error.code, detail: error.message });
  }
  try {
    const report = checkEngine(name, opts.engine, policyPath, ambient);
    if (report) {
      hooksVerified = report.hooksVerified;
      for (const issue of report.issues) missing.push(typeof issue === 'string' ?
        { kind: 'launch', name, reason: 'assembly-blocked', detail: issue } : issue);
    } else {
      for (const ref of selection) {
        const issue = localAssetIssue(dir, ref, ambient);
        if (issue) missing.push(issue);
      }
    }
  } catch (error) {
    if (!(error instanceof AcmError)) throw error;
    missing.push({ kind: 'launch', name, reason: error.code, detail: error.message });
  }
  const status = missing.length ? 'incomplete' : 'ready';
  return { name, status, missing, verdict: { basis: 'local-launch', status },
    ...(variables.length && { launchVariables: launchVariableView(variables) }),
    ...((assembly.hooks.require_native || selection.some(({ kind }) => kind === 'hooks')) &&
      { nativeHookRegistration: hooksVerified ? 'verified' : 'not-checked' }) };
}

function describe(dir, opts) {
  const profile = capture(dir, 'profile', opts.name);
  fail(profile, `Unknown local ACM env: ${opts.name}.`, 'PORTABLE_CONFIG');
  const { description } = profileLayer(profile, opts.name, false);
  const common = commonSnapshot(dir, false).layer;
  const policy = { ...common, acmProfiles: envMap(activeProfiles(dir, common)) };
  const layers = selectedEnvLayers(policy, [opts.name]);
  const merged = mergeAssemblyLayers(layers);
  const variables = launchDeclarations(policy, opts.name);
  const selected = entries(merged);
  const origin = opts.origin && libraryOrigin(opts.origin);
  const descriptions = opts.json ? {} : Object.fromEntries(['skills', 'mcp'].filter(kind => opts[kind])
    .map(kind => [kind, capabilityDescriptions(layers, kind)]));
  for (const [kind, rows] of Object.entries(selected)) {
    selected[kind] = rows.flatMap(row => {
      const source = layers.findLast(([, layer]) => row.file ? layer[kind]?.file === row.file :
        layer[kind]?.[row.required ? 'required' : row.mode]?.includes(row.id))?.[0] ? 'profile' : 'common';
      const metadata = kind === 'skills' || !opts.json && opts[kind] ? describeAsset(dir, kind, row) : {};
      if (origin && (kind !== 'skills' || libraryOrigin(metadata.origin) !== origin)) return [];
      if (descriptions[kind]) metadata.description = descriptions[kind].get(row.id.toLowerCase()) ?? metadata.description ?? 'No description available';
      return [{ ...row, source, ...(kind === 'skills' && { origin: libraryOrigin(metadata.origin) }), ...(!opts.json && { metadata }) }];
    });
    if (opts.origin && !selected[kind].length) delete selected[kind];
  }
  if (!origin || ['plugin', 'official'].includes(origin)) {
    const existing = new Set((selected.skills ?? []).map(row => row.id));
    const native = (dir.nativeSkills ?? []).filter(row => !existing.has(row.id) && (!origin || row.origin === origin));
    if (native.length) (selected.skills ??= []).push(...native.map(({ id, mode, origin }) => {
      const file = dir.nativeSkillFiles?.get(id);
      const description = descriptions.skills?.get(id) ?? (file && readSkillSummary(file, id.split(':').at(-1))?.description);
      return { id, mode, origin, source: 'native', ...(!opts.json && { metadata: { origin,
        ...(descriptions.skills && { description: description || 'No description available' }) } }) };
    }));
  }
  return { name: opts.name, ...(description && { description }),
    ...(!opts.origin && variables.length && { launchVariables: launchVariableView(variables) }),
    entries: selected, requireNativeHooks: {
    value: !opts.origin && merged.hooks.require_native,
    sources: opts.origin ? [] : [...new Set(layers.filter(([, layer]) => layer.hooks?.require_native).map(([name]) => name ? 'profile' : 'common'))],
  } };
}

function describeAsset(dir, kind, row) {
  if (kind === 'skills') return describeSkill(dir, row.id);
  if (!dir.assets) return {};
  const relative = ['rules', 'instructions'].includes(kind) ? kind + '/' + row.file :
    kind === 'workflows' ? 'workflows/' + row.id + '/WORKFLOW.md' : null;
  if (!relative || !safeMember(relative)) return {};
  const file = path.join(dir.assets, relative);
  try {
    physicalDirectory(path.dirname(file));
    const info = stat(file);
    return info?.isFile() && info.nlink === 1 ? { lastModified: new Date(info.mtimeMs).toISOString().slice(0, 10) } : {};
  } catch { return {}; }
}

function describeSkill(dir, id) {
  const sources = ['personal', 'third-party'].map(category => ({
    root: dir.assets ? path.join(dir.assets, 'skills', category) : dir.deviceRoots?.[`skills-${category}`],
    origin: category === 'personal' ? 'self-developed' : category,
  })).filter(source => source.root);
  if (dir.skills) sources.push({ root: dir.skills });
  const matches = [];
  for (const { root, origin } of sources) {
    const folder = path.join(root, id);
    try {
      const info = readLocalFile(path.join(folder, 'SKILL.md'), 1024 * 1024);
      if (!info) continue;
      const summary = skillSummary(bytesOf(info).subarray(0, 8192).toString('utf8'), id);
      if (!summary) return {};
      const lastModified = origin && new Date(info.stamp[2]).toISOString().slice(0, 10);
      matches.push({ ...summary, ...(origin && { origin, lastModified }) });
    } catch { /* A nonphysical or unreadable candidate does not establish its origin. */ }
  }
  return matches.length === 1 ? matches[0] : {};
}

function fromToml(file, parser) {
  const full = path.resolve(file);
  fail(path.extname(full) === '.toml', 'Use a standalone local TOML file.');
  const row = readTomlFile(full);
  fail(row, 'Source TOML does not exist.');
  const files = { '': row };
  return { files, layer: parser(files) };
}

function apply(dir, opts) {
  const name = path.basename(opts.source, '.toml');
  fail(isId(name), 'Source filename must be NAME.toml.');
  const profileFile = path.resolve(opts.source);
  fail(!contains(dir.control, profileFile), 'Use a source outside the local ACM control plane.');
  const profile = fromToml(profileFile, files => profileLayer(files, name).layer);
  const current = commonSnapshot(dir);
  const folder = path.dirname(profileFile);
  const nearbyCommon = path.join(folder, 'config.toml');
  const commonFile = opts.common ?? (profileFile !== nearbyCommon && stat(nearbyCommon) && nearbyCommon);
  const common = commonFile ? fromToml(commonFile, commonLayer) : { ...current, files: current.files ?? minimalCommon };
  fail(!current.files || fingerprint(current.files) === fingerprint(common.files), 'Common config differs. Apply cannot replace it.', 'PORTABLE_CONFLICT');
  const ordinary = capture(dir, 'profile', name);
  fail(!ordinary || fingerprint(ordinary) === fingerprint(profile.files), 'Profile already exists with different content. Edit it directly or remove it first.', 'PORTABLE_CONFLICT');
  const nearbySkills = path.join(folder, 'skills');
  const assetRoot = opts.assets ?? dir.sources.skills ?? (stat(nearbySkills) && nearbySkills);
  const sources = assetRoot && physicalDirectory(path.resolve(assetRoot));
  const sourceDir = { ...dir, roots: dir.sources, skills: sources || dir.skills, writeLocations: false };
  const acmProfiles = { ...envMap(activeProfiles(dir)), [name]: profile.layer };
  const assembled = mergeAssemblyLayers(selectedEnvLayers({ ...common.layer, acmProfiles }, [name]));
  const selection = [...required(common.layer, {}), ...references(assembled)];
  const decisions = new Map(), changes = [], reused = [];
  const read = boundedReader(({ kind, name }) => {
    const key = assetKey({ kind, name });
    const before = resourceSnapshot(dir, kind, name);
    let choice = before;
    if (!before.unsafe && (kind === 'skill' ? sources : dir.sources[kind])) {
      const incoming = resourceSnapshot(sourceDir, kind, name);
      if (incoming.unsafe) choice = incoming;
      else if (before.files && incoming.files && fingerprint(before.files) !== fingerprint(incoming.files)) choice = { unsafe: 'conflict' };
      else if (!before.files && incoming.files) {
        choice = incoming;
        decisions.set(key, { kind, name, before: null, after: incoming.files });
      }
    }
    if (choice.files && !decisions.has(key)) reused.push(kind === 'skill' ? name : key);
    return choice;
  });
  const { missing } = availability(selection, read);
  if (missing.length) return { name, status: 'incomplete', missing: [...new Map(missing.map(issue => [JSON.stringify(issue), issue])).values()] };
  changes.push(...decisions.values());
  if (!current.files) changes.push({ kind: 'common', name: 'common', before: null, after: common.files });
  if (!ordinary) changes.push({ kind: 'profile', name, before: null, after: profile.files });
  for (const change of changes) replace(dir, change);
  return { name, status: changes.length ? 'applied' : 'unchanged', reused, installed: changes.map(({ kind, name }) => ({ kind, name })) };
}

function zip(mode, input) {
  const result = spawnSync(pythonCommand(), ['-IBS', zipTool, mode], { input, maxBuffer: 100 * 1024 * 1024, timeout: 30000,
    cwd: path.parse(process.execPath).root, windowsHide: true });
  fail(result.status === 0, 'Invalid, oversized or unsupported ZIP archive, or Python unavailable.', 'PORTABLE_ZIP');
  return result.stdout;
}

function pack(dir, destination) {
  const archive = path.resolve(destination);
  fail(path.extname(archive).toLowerCase() === '.zip', 'Export destination must end in .zip.', 'PORTABLE_ZIP');
  fail(![dir.control, dir.skills, dir.state, ...dir.native, ...Object.values(dir.roots)].some(root => contains(root, archive)),
    'Choose an export destination outside native state, ACM and Skill directories.');
  physicalDirectory(path.dirname(archive));
  const common = commonSnapshot(dir);
  fail(common.files, 'There is no common config to export.', 'PORTABLE_CONFIG');
  const profiles = activeProfiles(dir);
  const invalid = profiles.filter(profile => profile.invalid);
  if (invalid.length) return { status: 'incomplete', missing: invalid.map(({ name, detail }) =>
    ({ kind: 'env', name, reason: 'invalid-definition', ...(detail && { detail }) })) };
  const layers = [{ name: 'common', layer: {} }, ...profiles];
  const assets = new Map(), missing = [];
  const read = readPlan(dir);
  for (const { name, layer } of layers) {
    const result = availability(required(common.layer, layer), read, false);
    missing.push(...result.missing.map(issue => ({ profile: name, ...issue })));
    for (const [key, resource] of result.resources) assets.set(key, resource);
  }
  if (missing.length) return { status: 'incomplete', missing };
  const files = { 'acm/config.toml': common.files[''] }, ids = [];
  for (const profile of profiles) files[`acm/profiles/${profile.name}.toml`] = profile.files[''];
  for (const { kind, name, files: content } of assets.values()) {
    if (packageDefinition(kind)) {
      if (kind === 'skill') ids.push(name);
      const folder = kind === 'skill' ? 'skills' : 'hooks';
      for (const [child, row] of Object.entries(content)) files[`${folder}/${name}/${child}`] = row;
    } else files[`${kind}/${name}`] = content[''];
  }
  verifyArchiveFiles(files);
  const data = zip('write', JSON.stringify(files));
  const stage = path.join(path.dirname(archive), '.acm-zip-' + randomUUID());
  try {
    fs.writeFileSync(stage, data, { flag: 'wx', mode: 0o600, flush: true });
    fs.linkSync(stage, archive);
  } finally { if (stat(stage)) fs.unlinkSync(stage); }
  return { status: 'exported', profiles: profiles.map(({ name }) => name), skills: ids.sort(), files: Object.keys(files).length };
}

function verifyArchiveFiles(files) {
  let count = 0, bytes = 0;
  const names = new Set();
  for (const [name, row] of Object.entries(files)) {
    const [kind, id, ...rest] = name.split('/');
    const valid = name === 'acm/config.toml' || /^acm\/profiles\/[a-z0-9-]+\.toml$/.test(name) && isId(path.posix.basename(name, '.toml')) ||
      kind === 'skills' && isId(id) && safeMember(rest.join('/')) ||
      kind === 'hooks' && isBoundAsset(kind, id) && safeMember(rest.join('/')) ||
      kind !== 'hooks' && isBoundAsset(kind, [id, ...rest].join('/'));
    fail(valid && !names.has(name.toLowerCase()), 'Invalid, private or duplicate ZIP member.', 'PORTABLE_ZIP');
    names.add(name.toLowerCase());
    bytes += validatePayload(row);
    fail(++count <= maxFiles && bytes <= maxBytes, 'ZIP archive contents exceed limits.', 'PORTABLE_ZIP');
  }
}

function unpack(source) {
  const file = path.resolve(source);
  fail(path.extname(file).toLowerCase() === '.zip', 'Import source must end in .zip.', 'PORTABLE_ZIP');
  const row = readLocalFile(file, limitZip);
  fail(row, 'ZIP source does not exist.', 'PORTABLE_ZIP');
  const files = JSON.parse(zip('read', bytesOf(row)));
  verifyArchiveFiles(files);
  let common;
  const profiles = new Map(), assets = new Map();
  for (const [name, item] of Object.entries(files)) {
    if (name === 'acm/config.toml') common = { files: { '': item }, layer: commonLayer({ '': item }) };
    else if (/^acm\/profiles\/[a-z0-9-]+\.toml$/.test(name) && isId(path.posix.basename(name, '.toml'))) {
      const id = path.posix.basename(name, '.toml');
      const files = { '': item };
      profiles.set(id, { files, ...profileLayer(files, id) });
    } else {
      const [folder, ...parts] = name.split('/');
      if (folder === 'skills' || folder === 'hooks') {
        const [id, ...trail] = parts;
        const resource = { kind: folder === 'skills' ? 'skill' : 'hooks', name: id }, key = assetKey(resource);
        if (!assets.has(key)) assets.set(key, { ...resource, files: Object.create(null) });
        assets.get(key).files[trail.join('/')] = item;
      } else {
        const resource = { kind: folder, name: parts.join('/') };
        const files = { '': item };
        inspectBoundAsset(resource.kind, resource.name, files);
        assets.set(assetKey(resource), { ...resource, files });
      }
    }
  }
  fail(common && profiles.size <= 64, 'ZIP must contain one common TOML and at most 64 profiles.', 'PORTABLE_ZIP');
  orderedEnvNames(Object.fromEntries([...profiles].map(([id, profile]) => [id, profile.layer])), [...profiles.keys()]);
  const chosen = [required(common.layer, {}), ...[...profiles.values()].map(({ layer }) => required(common.layer, layer))].flat();
  const referenced = new Set();
  for (const ref of chosen) {
    const closure = resolveAsset(ref, resource => assets.get(assetKey(resource)) ?? {});
    for (const key of closure.resources.keys()) referenced.add(key);
  }
  for (const [key, { kind, name, files }] of assets) {
    fail(referenced.has(key), 'ZIP contains an unreferenced asset.', 'PORTABLE_ZIP');
    if (packageDefinition(kind)) validatePackage(kind, name, files);
  }
  return { common, profiles, assets };
}

function importPackage(dir, incoming, force) {
  const changes = [], results = [], offered = new Map(), held = [];
  function decide(kind, name, after, validate) {
    const previous = resourceSnapshot(dir, kind, name);
    const before = previous.files;
    let issue = previous.unsafe;
    if (before && validate) {
      try { validate(before); } catch { issue = 'unrecognized-local-content'; }
    }
    if (issue) return { kind, name, action: 'skipped', reason: issue };
    if (fingerprint(before) === fingerprint(after)) return { kind, name, action: 'reused' };
    if (before && !force) return { kind, name, action: 'skipped', reason: 'conflict' };
    return { kind, name, action: before ? 'overwritten' : 'added', change: { kind, name, before, after } };
  }
  function record({ change, ...result }) {
    if (change) changes.push(change);
    results.push(result);
  }
  for (const [key, { kind, name, files }] of incoming.assets) {
    const validate = packageDefinition(kind) ? undefined : existing => inspectBoundAsset(kind, name, existing);
    const decision = decide(kind, name, files, validate);
    offered.set(key, decision.reason ? { unsafe: decision.reason } : { files });
    record(decision);
  }
  const previousProfiles = activeProfiles(dir);
  const prior = new Map(previousProfiles.filter(row => !row.invalid).map(row => [row.name, row.layer]));
  const knownCommon = resourceSnapshot(dir, 'common', 'common');
  let current;
  if (knownCommon.files) {
    try { current = commonLayer(knownCommon.files); } catch { /* Keep unrecognized local data. */ }
  }
  const common = decide('common', 'common', incoming.common.files, commonLayer);
  const projected = readPlan(dir, offered);
  const { missing: missingCommon } = availability(required(incoming.common.layer, {}), projected);
  if (missingCommon.length && !common.reason) {
    held.push({ name: 'common', missing: missingCommon });
    record({ kind: 'common', name: 'common', action: 'skipped', reason: 'incomplete' });
  } else record(common);
  const plannedCommon = common.change && !missingCommon.length ? incoming.common.layer : current;
  const published = new Map();
  const definitions = Object.fromEntries([...incoming.profiles].map(([id, profile]) => [id, profile.layer]));
  for (const name of orderedEnvNames(definitions, [...incoming.profiles.keys()])) {
    const profile = incoming.profiles.get(name);
    const { missing } = availability(required(incoming.common.layer, profile.layer), projected);
    for (const dependency of orderedEnvNames(definitions, [name]).slice(0, -1)) {
      if (!isDeepStrictEqual(published.get(dependency) ?? prior.get(dependency), definitions[dependency])) {
        missing.push({ kind: 'env', name: dependency, reason: 'missing-or-conflicting-include' });
      }
    }
    if (!plannedCommon || fingerprintAssembly(plannedCommon, profile.layer) !== fingerprintAssembly(incoming.common.layer, profile.layer)) {
      missing.push({ kind: 'common', name: 'common', reason: 'missing-or-conflicting-common-config' });
    }
    if (missing.length) {
      held.push({ name, missing });
      record({ kind: 'profile', name, action: 'skipped', reason: 'incomplete' });
    } else {
      const decision = decide('profile', name, profile.files, files => profileLayer(files, name));
      record(decision);
      if (!decision.reason) published.set(name, profile.layer);
    }
  }
  fail(new Set([...previousProfiles.map(row => row.name), ...published.keys()]).size <= 64, 'Profile import would exceed the local limit.');
  const consumers = new Map([...prior, ...published]);
  const overwrittenAssets = changes.filter(change => change.before && change.kind !== 'profile' && change.kind !== 'common');
  const uses = new Map();
  if (overwrittenAssets.length) {
    const existing = readPlan(dir);
    for (const [owner, layer] of [['', {}], ...consumers]) {
      const oldLayer = owner ? prior.get(owner) : {};
      const old = current && oldLayer ? availability(required(current, oldLayer), existing, false).resources.keys() : [];
      const added = plannedCommon ? availability(required(plannedCommon, layer), projected, false).resources.keys() : [];
      uses.set(owner, new Set([...old, ...added]));
    }
  }
  const sharedImpact = changes.filter(change => change.before && change.kind !== 'profile').map(({ kind, name }) => ({
    kind, name, profiles: (kind === 'common' ? [...consumers].filter(([, layer]) =>
      !current || fingerprintAssembly(plannedCommon, layer) !== fingerprintAssembly(current, layer)).map(([id]) => id) :
      [...consumers.keys()].filter(owner => uses.get(owner)?.has(assetKey({ kind, name })))).sort(),
    commonProfile: kind === 'common' || uses.get('')?.has(assetKey({ kind, name })) || false,
  }));
  let backupBytes = 0;
  for (const { before } of changes) for (const row of Object.values(before ?? {})) backupBytes += bytesOf(row).length;
  fail(backupBytes <= maxBytes, 'Import backups would exceed the local receipt limit.');
  return publishImport(dir, changes, { results, incomplete: held, sharedImpact });
}

function fingerprintAssembly(common, profile) {
  return JSON.stringify([mergeAssembly(common, profile), mergeLaunchVariables(common, profile).sort(([a], [b]) => a.localeCompare(b, 'en'))]);
}

function neededElsewhere(dir, kind, name) {
  const profiles = activeProfiles(dir);
  if (kind === 'profile') return profiles.some(row => row.name !== name && row.layer?.include?.includes(name));
  if (profiles.some(row => row.invalid)) return true;
  if (kind === 'common') return profiles.length > 0;
  const common = commonSnapshot(dir).layer;
  const key = assetKey({ kind, name });
  const read = readPlan(dir);
  return [{ layer: {} }, ...profiles].some(({ layer }) => {
    const result = availability(required(common, layer), read, false);
    return result.resources.has(key) || result.missing.some(issue => issue.kind === kind);
  });
}

export function portable(action, opts) {
  const dir = opts.source && ['list', 'describe'].includes(action) ? browseSource(opts.source) : directories();
  if (!opts.source && (action === 'describe' || action === 'list' && opts.origin)) {
    const device = defaultDevicePath(defaultPolicyPath());
    try { if (stat(device)) dir.deviceRoots = readLaunchDevice(device, 'DEVICE_REQUIRED').roots; }
    catch { /* Listing unclassified portable assets still works without a usable device map. */ }
    const root = process.env.CODEX_HOME ?? path.join(dir.home, '.codex');
    try {
      const conf = path.join(root, 'config.toml');
      const native = stat(conf)?.isFile() ? readUserConfig(conf, 'Codex config') : {};
      if (action === 'describe' && !opts.json && opts.skills) dir.nativeSkillFiles = new Map();
      dir.nativeSkills = codexOriginSkills(root, native.skills?.config, native.plugins, undefined, dir.nativeSkillFiles);
    } catch { /* Native inventory is optional for portable operations. */ }
  }
  if (opts.locations) Object.assign(dir, loadLocations(opts.locations, dir));
  else { dir.roots = {}; dir.sources = {}; }
  dir.writeLocations = ['apply', 'import', 'undo-import'].includes(action);
  if (action === 'list') return { profiles: activeProfiles(dir, commonSnapshot(dir, false).layer).filter(row => !row.invalid)
    .filter(({ name }) => !opts.origin || describe(dir, { ...opts, name, json: true }).entries.skills?.length)
    .map(({ name, description }) => ({ name, ...(description && { description }) })) };
  if (action === 'describe') return describe(dir, opts);
  if (action === 'check') return checkProfile(dir, opts);
  if (action === 'export') return pack(dir, opts.output);
  if (action === 'import') {
    const incoming = unpack(opts.source);
    return withDeviceLock(dir, () => importPackage(dir, incoming, opts.force));
  }
  if (action === 'remove' && !opts.yes) {
    const target = resourcePath(dir, 'profile', opts.name);
    const exists = Boolean(capture(dir, 'profile', opts.name));
    return { name: opts.name, status: exists ? 'would-remove' : 'unchanged', path: target,
      references: exists ? [...dotenvReferences(opts.name, process.cwd(), dir.home),
        ...activeProfiles(dir).filter(row => row.layer?.include?.includes(opts.name)).map(row => resourcePath(dir, 'profile', row.name))] : [] };
  }
  return withDeviceLock(dir, () => {
    if (action === 'apply') return apply(dir, opts);
    if (action === 'undo-import') return undoImport(dir, opts.name, (kind, name) => neededElsewhere(dir, kind, name));
    const before = capture(dir, 'profile', opts.name);
    fail(!before || !neededElsewhere(dir, 'profile', opts.name), `ACM env is included by another env: ${opts.name}.`, 'PORTABLE_CONFIG');
    if (before) replace(dir, { kind: 'profile', name: opts.name, before, after: null });
    return { name: opts.name, status: before ? 'removed' : 'unchanged', path: resourcePath(dir, 'profile', opts.name) };
  });
}
