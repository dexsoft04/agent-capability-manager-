import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { validateAssemblyLayer, mergeAssembly } from './assembly.mjs';
import { isId, isLocalPath, parseUserToml } from './config.mjs';
import { pythonCommand } from './host.mjs';
import { publishImport, replace, undoImport, withDeviceLock } from './portable-batch.mjs';
import { bytesOf, capture, fail, fingerprint, maxBytes, maxFiles, physicalDirectory,
  readLocalFile, readSkill, readTomlFile, resourceSnapshot, safeMember, stat, validatePayload, validateSkill } from './portable-files.mjs';
import { skillSummary } from './skill-summary.mjs';

const minimalCommon = { '': { data: Buffer.from('version = 2\n').toString('base64'), executable: false } };
const limitZip = maxBytes + 1024 * 1024;
const kinds = ['rules', 'instructions', 'skills', 'workflows', 'subagents', 'mcp', 'hooks'];
const zipTool = fileURLToPath(new URL('./acm-zip.py', import.meta.url));

function contains(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

function directories() {
  const home = physicalDirectory(process.platform === 'win32' ? process.env.USERPROFILE : process.env.HOME);
  fail(stat(home)?.isDirectory(), 'Expected an existing local home.');
  const agents = physicalDirectory(path.join(home, '.agents'), { windThroughRootLink: true });
  const control = physicalDirectory(path.join(agents, 'acm'), { windThroughRootLink: true });
  const skills = path.join(agents, 'skills');
  const stateRoot = process.env.XDG_STATE_HOME || path.join(home, '.local', 'state');
  const state = physicalDirectory(path.join(physicalDirectory(stateRoot), 'acm'));
  const native = [path.join(home, '.codex'), process.env.CODEX_HOME].filter(root => root && isLocalPath(root, process.platform))
    .flatMap(root => [root, ...(stat(root) ? [fs.realpathSync(root)] : [])]);
  fail([control, skills, state].every((root, index, roots) =>
    roots.every((other, j) => index === j || !contains(other, root)) &&
    native.every(other => !contains(other, root) && !contains(root, other))), 'ACM locations overlap native state or each other.');
  return { control, profiles: physicalDirectory(path.join(control, 'profiles')), skills, state, native };
}

function browseSource(source) {
  const assets = physicalDirectory(path.resolve(source));
  const control = physicalDirectory(path.join(assets, 'acm'));
  return { control, profiles: physicalDirectory(path.join(control, 'profiles')), assets };
}

function commonLayer(files) {
  const data = parseUserToml(bytesOf(files['']), 'Common config');
  validateAssemblyLayer(data, 'Common config', true);
  fail(!data.rules || path.posix.basename(data.rules.file) === 'AGENTS.md',
    'Common rules must reference a complete AGENTS.md file.', 'PORTABLE_CONFIG');
  return data;
}

function profileLayer(files, name) {
  const { description, ...layer } = parseUserToml(bytesOf(files['']), 'Profile ' + name);
  fail(description === undefined || typeof description === 'string' && /^[ -~]{1,160}$/.test(description) && description.trim(),
    'Profile description must be a short line of printable text.', 'PORTABLE_CONFIG');
  validateAssemblyLayer(layer, name);
  const rule = layer.rules?.file && path.posix.basename(layer.rules.file);
  fail(!rule || rule === `AGENTS.${name}.md`, `Profile rules must reference the complete AGENTS.${name}.md file.`, 'PORTABLE_CONFIG');
  return { layer, description };
}

function entries(assembly) {
  return Object.fromEntries(kinds.map(kind => [kind, ['rules', 'instructions'].includes(kind)
    ? (assembly[kind] ? [assembly[kind]] : []) : kind === 'hooks' ? assembly.hooks.selection ?? [] : assembly[kind]]));
}

function required(common, profile) {
  return Object.entries(entries(mergeAssembly(common, profile))).flatMap(([kind, rows]) => rows
    .filter(row => row.mode !== 'disabled').map(row => ({ kind, name: row.id ?? row.file })));
}

function activeProfiles(dir) {
  if (!stat(dir.profiles)) return [];
  const names = fs.readdirSync(dir.profiles).filter(file => file.endsWith('.toml') && isId(file.slice(0, -5)));
  fail(names.length <= 64, 'Too many local profiles.');
  return names.sort().map(file => {
    const name = file.slice(0, -5);
    const snapshot = resourceSnapshot(dir, 'profile', name);
    try { return { name, files: snapshot.files, ...profileLayer(snapshot.files, name) }; }
    catch { return { name, invalid: true }; }
  });
}

function commonSnapshot(dir) {
  const files = capture(dir, 'common', 'common');
  return { files, layer: commonLayer(files ?? minimalCommon) };
}

function availability(dir, references, offered = new Map()) {
  return references.flatMap(({ kind, name }) => {
    if (kind !== 'skills') return [{ kind, name, reason: 'no-verified-portable-location' }];
    const candidate = offered.get(name);
    if (candidate) return candidate.missing ? [{ kind, name, reason: candidate.missing,
      ...(candidate.detail && { detail: candidate.detail }) }] : [];
    const current = resourceSnapshot(dir, 'skill', name);
    return current.files ? [] : [{ kind, name, reason: current.unsafe ?? 'missing', ...(current.detail && { detail: current.detail }) }];
  });
}

function checkProfile(dir, name) {
  const profile = capture(dir, 'profile', name);
  fail(profile, `Unknown local profile: ${name}.`, 'PORTABLE_CONFIG');
  const selection = required(commonSnapshot(dir).layer, profileLayer(profile, name).layer);
  const missing = availability(dir, selection);
  return { name, status: missing.length ? 'incomplete' : 'ready', missing };
}

function describe(dir, opts) {
  const profile = capture(dir, 'profile', opts.name);
  fail(profile, `Unknown local profile: ${opts.name}.`, 'PORTABLE_CONFIG');
  const { layer, description } = profileLayer(profile, opts.name);
  const common = commonSnapshot(dir).layer, merged = mergeAssembly(common, layer);
  const selected = entries(merged);
  for (const [kind, rows] of Object.entries(selected)) {
    selected[kind] = rows.flatMap(row => {
      const source = row.file ? (layer[kind] ? 'profile' : 'common') :
        layer[kind]?.[row.mode]?.includes(row.id) ? 'profile' : 'common';
      const metadata = !opts.json || opts.origin ? describeAsset(dir, kind, row) : {};
      if (opts.origin && metadata.origin !== opts.origin) return [];
      return [{ ...row, source, ...(!opts.json && { metadata }) }];
    });
    if (opts.origin && !selected[kind].length) delete selected[kind];
  }
  return { name: opts.name, ...(description && { description }), entries: selected, requireNativeHooks: {
    value: !opts.origin && merged.hooks.require_native,
    sources: opts.origin ? [] : [...(common.hooks?.require_native ? ['common'] : []), ...(layer.hooks?.require_native ? ['profile'] : [])],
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
  const sources = dir.assets ? ['personal', 'third-party'].map(category => ({
    root: path.join(dir.assets, 'skills', category), origin: category === 'personal' ? 'self-developed' : category,
  })) : [{ root: dir.skills }];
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
    } catch { return {}; }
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
  fail(!contains(dir.control, path.resolve(opts.source)), 'Use a source outside the local ACM control plane.');
  const profile = fromToml(opts.source, files => profileLayer(files, name).layer);
  const current = commonSnapshot(dir);
  const common = opts.common ? fromToml(opts.common, commonLayer) : { ...current, files: current.files ?? minimalCommon };
  fail(!current.files || fingerprint(current.files) === fingerprint(common.files), 'Common config differs. Apply cannot replace it.', 'PORTABLE_CONFLICT');
  const ordinary = capture(dir, 'profile', name);
  fail(!ordinary || fingerprint(ordinary) === fingerprint(profile.files), 'Profile already exists with different content. Edit it directly or remove it first.', 'PORTABLE_CONFLICT');
  const sources = opts.assets && physicalDirectory(path.resolve(opts.assets));
  const selected = required(common.layer, profile.layer);
  const offered = new Map();
  const changes = [], reused = [];
  for (const { kind, name: id } of selected) {
    if (kind !== 'skills') continue;
    const before = resourceSnapshot(dir, 'skill', id);
    const incoming = sources && readSkill(path.join(sources, id), id);
    if (before.unsafe) offered.set(id, { missing: before.unsafe, detail: before.detail });
    else if (before.files && incoming && fingerprint(before.files) !== fingerprint(incoming)) offered.set(id, { missing: 'conflict' });
    else if (before.files) reused.push(id);
    else if (incoming) {
      offered.set(id, {});
      changes.push({ kind: 'skill', name: id, before: null, after: incoming });
    }
  }
  const missing = availability(dir, selected, offered);
  if (missing.length) return { name, status: 'incomplete', missing };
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
  fail(![dir.control, dir.skills, dir.state, ...dir.native].some(root => contains(root, archive)),
    'Choose an export destination outside native state, ACM and Skill directories.');
  physicalDirectory(path.dirname(archive));
  const common = commonSnapshot(dir);
  fail(common.files, 'There is no common config to export.', 'PORTABLE_CONFIG');
  const profiles = activeProfiles(dir);
  fail(!profiles.some(profile => profile.invalid), 'Repair invalid Profile TOML before export.', 'PORTABLE_CONFIG');
  const layers = [{ name: 'common', layer: {} }, ...profiles];
  const missing = layers.flatMap(({ name, layer }) => availability(dir, required(common.layer, layer))
    .map(issue => ({ profile: name, ...issue })));
  if (missing.length) return { status: 'incomplete', missing };
  const files = { 'acm/config.toml': common.files[''] };
  for (const profile of profiles) files[`acm/profiles/${profile.name}.toml`] = profile.files[''];
  const ids = new Set(layers.flatMap(({ layer }) => required(common.layer, layer).filter(row => row.kind === 'skills').map(row => row.name)));
  for (const id of ids) {
    const skill = capture(dir, 'skill', id);
    fail(skill, `Required Skill ${id} changed during export.`, 'PORTABLE_DRIFT');
    for (const [name, row] of Object.entries(skill)) files[`skills/${id}/${name}`] = row;
  }
  verifyArchiveFiles(files);
  const data = zip('write', JSON.stringify(files));
  const stage = path.join(path.dirname(archive), '.acm-zip-' + randomUUID());
  try {
    fs.writeFileSync(stage, data, { flag: 'wx', mode: 0o600, flush: true });
    fs.linkSync(stage, archive);
  } finally { if (stat(stage)) fs.unlinkSync(stage); }
  return { status: 'exported', profiles: profiles.map(({ name }) => name), skills: [...ids].sort(), files: Object.keys(files).length };
}

function verifyArchiveFiles(files) {
  let count = 0, bytes = 0;
  const names = new Set();
  for (const [name, row] of Object.entries(files)) {
    const [kind, id, ...rest] = name.split('/');
    const valid = name === 'acm/config.toml' || /^acm\/profiles\/[a-z0-9-]+\.toml$/.test(name) && isId(path.posix.basename(name, '.toml')) ||
      kind === 'skills' && isId(id) && safeMember(rest.join('/'));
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
  const profiles = new Map(), skills = new Map();
  for (const [name, item] of Object.entries(files)) {
    if (name === 'acm/config.toml') common = { files: { '': item }, layer: commonLayer({ '': item }) };
    else if (/^acm\/profiles\/[a-z0-9-]+\.toml$/.test(name) && isId(path.posix.basename(name, '.toml'))) {
      const id = path.posix.basename(name, '.toml');
      const files = { '': item };
      profiles.set(id, { files, ...profileLayer(files, id) });
    } else {
      const [root, id, ...trail] = name.split('/');
      fail(root === 'skills' && isId(id) && trail.length, 'ZIP contains a path outside the portable format.', 'PORTABLE_ZIP');
      if (!skills.has(id)) skills.set(id, Object.create(null));
      skills.get(id)[trail.join('/')] = item;
    }
  }
  fail(common && profiles.size <= 64, 'ZIP must contain one common TOML and at most 64 profiles.', 'PORTABLE_ZIP');
  const chosen = [required(common.layer, {}), ...[...profiles.values()].map(({ layer }) => required(common.layer, layer))].flat();
  for (const [id, files] of skills) {
    fail(chosen.some(ref => ref.kind === 'skills' && ref.name === id), 'ZIP contains an unreferenced Skill.', 'PORTABLE_ZIP');
    validateSkill(id, files);
  }
  return { common, profiles, skills };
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
  for (const [name, files] of incoming.skills) {
    const decision = decide('skill', name, files);
    offered.set(name, decision.reason ? { missing: decision.reason } : {});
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
  const missingCommon = availability(dir, required(incoming.common.layer, {}), offered);
  if (missingCommon.length && !common.reason) {
    held.push({ name: 'common', missing: missingCommon });
    record({ kind: 'common', name: 'common', action: 'skipped', reason: 'incomplete' });
  } else record(common);
  const plannedCommon = common.change && !missingCommon.length ? incoming.common.layer : current;
  const published = new Map();
  for (const [name, profile] of incoming.profiles) {
    const missing = availability(dir, required(incoming.common.layer, profile.layer), offered);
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
  const sharedImpact = changes.filter(change => change.before && change.kind !== 'profile').map(({ kind, name }) => ({
    kind, name, profiles: [...consumers].filter(([, layer]) => kind === 'common'
      ? !current || fingerprintAssembly(plannedCommon, layer) !== fingerprintAssembly(current, layer)
      : plannedCommon && required(plannedCommon, layer).some(ref => ref.kind === 'skills' && ref.name === name)).map(([id]) => id).sort(),
    commonProfile: kind === 'common' || Boolean(plannedCommon && required(plannedCommon, {}).some(ref => ref.kind === 'skills' && ref.name === name)),
  }));
  let backupBytes = 0;
  for (const { before } of changes) for (const row of Object.values(before ?? {})) backupBytes += bytesOf(row).length;
  fail(backupBytes <= maxBytes, 'Import backups would exceed the local receipt limit.');
  return publishImport(dir, changes, { results, incomplete: held, sharedImpact });
}

function fingerprintAssembly(common, profile) {
  return JSON.stringify(mergeAssembly(common, profile));
}

function neededElsewhere(dir, kind, name) {
  if (kind === 'profile') return false;
  const profiles = activeProfiles(dir);
  if (profiles.some(row => row.invalid)) return true;
  if (kind === 'common') return profiles.length > 0;
  const common = commonSnapshot(dir).layer;
  return [{ layer: {} }, ...profiles].some(({ layer }) => required(common, layer)
    .some(ref => ref.kind === 'skills' && ref.name === name));
}

export function portable(action, opts) {
  const dir = opts.source && ['list', 'describe'].includes(action) ? browseSource(opts.source) : directories();
  if (action === 'list') return { profiles: activeProfiles(dir).filter(row => !row.invalid)
    .map(({ name, description }) => ({ name, ...(description && { description }) })) };
  if (action === 'describe') return describe(dir, opts);
  if (action === 'check') return checkProfile(dir, opts.name);
  if (action === 'export') return pack(dir, opts.output);
  if (action === 'import') {
    const incoming = unpack(opts.source);
    return withDeviceLock(dir, () => importPackage(dir, incoming, opts.force));
  }
  if (action === 'remove' && opts.dryRun) return { name: opts.name,
    status: capture(dir, 'profile', opts.name) ? 'would-remove' : 'unchanged' };
  return withDeviceLock(dir, () => {
    if (action === 'apply') return apply(dir, opts);
    if (action === 'undo-import') return undoImport(dir, opts.name, (kind, name) => neededElsewhere(dir, kind, name));
    const before = capture(dir, 'profile', opts.name);
    if (before && !opts.dryRun) replace(dir, { kind: 'profile', name: opts.name, before, after: null });
    return { name: opts.name, status: before ? opts.dryRun ? 'would-remove' : 'removed' : 'unchanged' };
  });
}
