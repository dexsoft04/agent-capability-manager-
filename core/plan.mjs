import fs from 'node:fs';
import { posixHost } from './host.mjs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { TextDecoder } from 'node:util';
import { AcmError, isId, isLocalPath, own, requireThat, resolveSelection } from './config.mjs';
import { adapterInfo, codexBundled, contamination, generatedConfig, probeVersion } from './adapters.mjs';
import { findSkills } from './native-discovery.mjs';
import { prepareCodexNative } from './native-verify.mjs';
import { compareAssembly, hasAssemblyRequests, mergeLaunchVariableLayers, selectedEnvLayers } from './assembly.mjs';

export const hash = (data) => createHash('sha256').update(data).digest('hex');
const maxFile = 1024 * 1024;
const secretText = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-(?:ant-|proj-)?[a-zA-Z0-9_-]{24,}|gh[pousr]_[a-zA-Z0-9]{30,}|github_pat_[a-zA-Z0-9_]{30,}|AKIA[A-Z0-9]{16})\b|\b(?:api[-_]?key|access[-_]?token|password|client[-_]?secret)\s*[:=]\s*['"][A-Za-z0-9_./+-]{16,}/i;
export const overlaps = (a, b) => {
  const relative = (from, to) => path.relative(from, to);
  const inside = (rel) => rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`));
  return inside(relative(a, b)) || inside(relative(b, a));
};

export function canonicalDirectory(p, where) {
  requireThat(isLocalPath(p, process.platform), `${where} 必须是本机绝对路径`);
  try {
    const final = fs.realpathSync(p);
    requireThat(isLocalPath(final, process.platform) && fs.statSync(final).isDirectory(), `${where} 不是可验证的本机目录`);
    return final;
  } catch (error) {
    if (error instanceof AcmError) throw error;
    throw new AcmError('PATH', `${where} 不存在或不可读`);
  }
}
export function workspaceForSelection(device, { workspace }) {
  requireThat(device.platform === process.platform, '不能在非本机平台使用设备配置', 'PLATFORM');
  return canonicalDirectory(workspace, '工作区');
}

export function availableAcmProfiles(policy, device, workspace) {
  try { workspaceForSelection(device, { workspace }); } catch { return []; }
  return Object.keys(policy.acmProfiles ?? {}).map(id => ({ id, roles: [] }));
}

function readAsset(base, relative) {
  const segments = relative.split('/');
  let current = base;
  for (const [index, part] of segments.entries()) {
    current = path.join(current, part);
    const st = fs.lstatSync(current);
    requireThat(!st.isSymbolicLink() && path.relative(current, fs.realpathSync(current)) === '', '资产不能经由符号链接或重解析点');
    requireThat(index + 1 === segments.length ? st.isFile() && st.nlink === 1 : st.isDirectory(), '资产必须是普通文件或目录；禁止硬链接');
  }
  const fd = fs.openSync(current, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const st = fs.fstatSync(fd);
    requireThat(st.isFile() && st.size <= maxFile && st.nlink === 1, '资产过大或并非独立普通文件');
    const data = Buffer.alloc(st.size + 1);
    let length = 0;
    while (length < data.length) {
      const n = fs.readSync(fd, data, length, data.length - length);
      if (!n) break;
      length += n;
    }
    requireThat(length === st.size, '资产在读取时发生变动');
    return data.subarray(0, length);
  } finally { fs.closeSync(fd); }
}

// Include the enclosing Git checkout for registered subdirectories/worktrees. No Git commands
// or project configuration are evaluated. Trust the explicitly supplied files, not the launch cwd.
const workspaceTrustRoot = Symbol('workspaceTrustRoot');
export function withWorkspaceTrust(device, { engine, workspace }) {
  if (!['codex', 'pi', 'claude'].includes(engine)) return device;
  const cwd = canonicalDirectory(workspace, '工作区');
  for (let dir = cwd; dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (fs.lstatSync(path.join(dir, '.git'), { throwIfNoEntry: false })) return { ...device, [workspaceTrustRoot]: dir };
  }
  return device;
}

function projectBoundaries(device) {
  const roots = new Set();
  const paths = [...Object.values(device.workspaces ?? {}).flat(), ...(device.allowedWorkspaces ?? []), ...Object.values(device.acmProfiles ?? {}).flat()];
  if (device[workspaceTrustRoot]) paths.push(device[workspaceTrustRoot]);
  for (const dir of paths) {
    let local;
    try { local = fs.realpathSync(dir); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    roots.add(local);
    for (let p = local;; p = path.dirname(p)) {
      try { fs.lstatSync(path.join(p, '.git')); roots.add(p); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (p === path.dirname(p)) break;
    }
  }
  return [...roots];
}
const inProjects = (roots, file) => roots.some((root) => {
  const rel = path.relative(root, file);
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`));
});
function requireTrustedPath(device, directories, files, nativeStateRoot) {
  const roots = projectBoundaries(device);
  for (const file of files) {
    const canonical = fs.realpathSync(file);
    const st = fs.lstatSync(file);
    requireThat((directories ? st.isDirectory() && file === canonical : st.isFile() && st.nlink === 1) &&
      !inProjects(roots, file) && !inProjects(roots, canonical),
      'ACM 策略与设备文件必须由操作者在受管工作区及其 Git 根之外明确指定；不能使用项目配置或文件链接', 'CONFIG_TRUST');
    const nativeState = nativeStateRoot && inProjects([nativeStateRoot], file) && inProjects([nativeStateRoot], canonical);
    if (posixHost && !(nativeState && directories)) {
      for (const origin of new Set([file, canonical])) {
        for (let p = origin;; p = path.dirname(p)) {
          const entry = fs.statSync(p);
          const stickyParent = p !== origin && entry.isDirectory() && (entry.mode & 0o1000) !== 0;
          requireThat((entry.uid === process.getuid() || entry.uid === 0) && (!(entry.mode & 0o022) || stickyParent),
            'ACM 策略、设备文件及其父目录不得由其他用户写入（系统粘滞目录除外）', 'CONFIG_TRUST');
          if (nativeState || path.dirname(p) === p) break;
        }
      }
    }
  }
}

export function requireTrustedConfiguration(device, ...files) {
  requireTrustedPath(device, false, files);
}

function approvedSkillLink(device, root, directory, candidate) {
  const id = path.basename(candidate);
  if (!directory || path.dirname(candidate) !== directory || !isId(id)) return false;
  const target = path.join(root, id);
  if (path.resolve(directory, fs.readlinkSync(candidate)) !== target ||
      !fs.lstatSync(target, { throwIfNoEntry: false })?.isDirectory()) return false;
  if (fs.realpathSync(candidate) !== target) return false;
  requireTrustedPath(device, true, [directory, target]);
  const file = path.join(target, 'SKILL.md');
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return false;
  requireTrustedConfiguration(device, file);
  return findSkills().nameOf(file) === id;
}

function overlapsDiscovery(device, root, directories, agentSkills, codexSkills, id) {
  const pending = [...directories], seen = new Set(), links = new Set();
  let budget = 24000;
  while (pending.length) {
    requireThat(--budget >= 0, '无法在预算内核对原生技能发现目录的链接', 'ASSET_ROOT');
    const candidate = pending.pop();
    if (overlaps(root, candidate)) return true;
    const entry = fs.lstatSync(candidate, { throwIfNoEntry: false });
    if (entry?.isSymbolicLink() && !links.has(candidate)) {
      // Keep verified legacy Codex entries usable without creating a second
      // discovery entry when the caller requests the same skill.
      if (approvedSkillLink(device, root, agentSkills, candidate) ||
          (path.basename(candidate).toLowerCase() !== id && approvedSkillLink(device, root, codexSkills, candidate))) continue;
      links.add(candidate);
      const target = path.resolve(path.dirname(candidate), fs.readlinkSync(candidate));
      let parent = target;
      while (!fs.existsSync(parent)) {
        requireThat(parent !== path.dirname(parent), 'Unreachable discovery volume', 'ASSET_ROOT');
        parent = path.dirname(parent);
      }
      if (overlaps(root, path.join(fs.realpathSync(parent), path.relative(parent, target)))) return true;
      pending.push(target);
    }
    if (!fs.existsSync(candidate)) continue;
    const real = fs.realpathSync(candidate);
    if (overlaps(root, real)) return true;
    if (seen.has(real) || !fs.statSync(real).isDirectory()) continue;
    seen.add(real);
    for (const entry of fs.readdirSync(real, { withFileTypes: true })) {
      if (entry.isDirectory() || entry.isSymbolicLink()) pending.push(path.join(real, entry.name));
    }
  }
  return false;
}

export function skillDestination(device, kind, id, ambient = process.env) {
  if (process.platform === 'win32') ambient = { ...ambient, HOME: ambient.USERPROFILE };
  requireThat(['personal', 'third-party'].includes(kind), '技能来源需选择 personal 或 third-party');
  requireThat(isId(id), '技能 ID 需要安全的目录名');
  const root = device.roots?.[`skills-${kind}`];
  const opposite = device.roots?.[kind === 'personal' ? 'skills-third-party' : 'skills-personal'];
  requireThat(root && canonicalDirectory(root, '既有技能库') === root, '技能库须由设备明确指向既有本机实体目录', 'ASSET_ROOT');
  requireTrustedPath(device, true, [root]);
  fs.accessSync(root, fs.constants.W_OK | fs.constants.X_OK);
  if (opposite) requireThat(!overlaps(root, canonicalDirectory(opposite, '另一技能库')), '自研与第三方技能库不能重叠', 'ASSET_ROOT');
  const discovered = [ambient.CODEX_HOME, ambient.PI_CODING_AGENT_DIR, ambient.CLAUDE_CONFIG_DIR, ambient.DSH_HOME]
    .filter(value => path.isAbsolute(value ?? '')).map(value => path.join(value, 'skills'));
  if (path.isAbsolute(ambient.HOME ?? '')) {
    discovered.push(...['.agents/skills', '.codex/skills', '.claude/skills', '.pi/agent/skills', '.dsh/skills']
      .map(value => path.join(ambient.HOME, value)));
  }
  const codexRoot = ambient.CODEX_HOME ?? (path.isAbsolute(ambient.HOME ?? '') ? path.join(ambient.HOME, '.codex') : undefined);
  const codexSkills = path.isAbsolute(codexRoot ?? '') ? path.join(codexRoot, 'skills') : undefined;
  if (path.isAbsolute(codexRoot ?? '')) discovered.push(path.join(codexRoot, 'plugins/cache'));
  if (posixHost) discovered.push('/etc/codex/skills');
  for (const workspace of projectBoundaries(device)) {
    for (let dir = workspace; dir !== path.dirname(dir); dir = path.dirname(dir)) {
      discovered.push(path.join(dir, '.agents/skills'), path.join(dir, '.codex/skills'));
    }
  }
  requireThat(!/(?:^|\/)(?:\.agents|\.codex|\.claude|\.dsh|\.pi(?:\/agent)?)\/skills(?:\/|$)/i.test(root.split(path.sep).join('/')) &&
    !overlapsDiscovery(device, root, new Set(discovered), ambient.HOME && path.join(ambient.HOME, '.agents/skills'), codexSkills, id),
    '资产库必须独立于引擎自动发现目录', 'ASSET_ROOT');
  const destination = path.join(root, id);
  const collisions = fs.readdirSync(root).filter(name => name.toLowerCase() === id.toLowerCase());
  requireThat(!collisions.length || (collisions.length === 1 && collisions[0] === id), '技能目标含大小写冲突', 'ASSET_CONFLICT');
  const current = fs.lstatSync(destination, { throwIfNoEntry: false });
  if (current) requireTrustedPath(device, true, [destination]);
  return { kind, id, root, destination, exists: Boolean(current) };
}

// Explicit installation only. Resolving or launching a Profile never writes HOME.
export function linkSkill(device, kind, id, ambient = process.env) {
  if (process.platform === 'win32') ambient = { ...ambient, HOME: ambient.USERPROFILE };
  requireThat((posixHost || process.platform === 'win32') && isLocalPath(ambient.HOME, process.platform), 'Expected a local home directory', 'ASSET_ROOT');
  const { destination, exists } = skillDestination(device, kind, id, ambient);
  requireThat(exists && !codexBundled.includes(id), 'Missing or reserved skill', 'ASSET_CONFLICT');
  const other = device.roots[kind === 'personal' ? 'skills-third-party' : 'skills-personal'];
  if (other) {
    requireTrustedPath(device, true, [other]);
    requireThat(!fs.readdirSync(other).some(name => name.toLowerCase() === id), 'Duplicate skill ID', 'ASSET_CONFLICT');
  }
  const file = path.join(destination, 'SKILL.md');
  requireTrustedConfiguration(device, file);
  const inventory = findSkills();
  inventory.scan(destination, 'personal', false, new Set(), true);
  requireThat(inventory.list.size === 1 && inventory.list.get(file)?.name === id, 'Expected one matching SKILL.md', 'ASSET_CONFLICT');
  const directory = path.join(ambient.HOME, '.agents/skills');
  requireTrustedPath(device, true, [ambient.HOME]);
  for (const dir of [path.dirname(directory), directory]) {
    if (!fs.lstatSync(dir, { throwIfNoEntry: false })) fs.mkdirSync(dir, { mode: 0o700 });
    requireTrustedPath(device, true, [dir]);
  }
  const entry = path.join(directory, id);
  const matches = fs.readdirSync(directory).filter(name => name.toLowerCase() === id);
  if (matches.length) {
    requireThat(matches.length === 1 && matches[0] === id && fs.lstatSync(entry).isSymbolicLink() &&
      fs.realpathSync(entry) === destination, 'Existing discovery entry differs', 'ASSET_CONFLICT');
    return { entry, destination, created: false };
  }
  fs.symlinkSync(destination, entry, process.platform === 'win32' ? 'junction' : 'dir');
  return { entry, destination, created: true };
}

export function verifyPolicyRoot(file, devicePath, device, { allowMissingCommon = false } = {}) {
  const root = path.dirname(file);
  const target = fs.realpathSync(root);
  if (root !== target) {
    const stat = fs.lstatSync(root);
    requireThat(stat.isSymbolicLink() && fs.realpathSync(path.dirname(root)) === path.dirname(root) &&
      ((posixHost && [process.getuid(), 0].includes(stat.uid)) ||
        (process.platform === 'win32' && isLocalPath(target, 'win32') &&
          target === path.join(process.env.USERPROFILE, '.local/share/acm/vault/07_AI-Assets/acm') &&
          root === path.join(process.env.USERPROFILE, '.agents/acm'))) &&
      device?.policyRoot === target && fs.readlinkSync(root) === target,
      'ACM HOME 整体软链必须指向设备 policyRoot 固定的绝对实体目录', 'CONFIG_TRUST');
  }
  if (root !== target || device?.policyRoot === target) {
    const lexicalDevice = path.resolve(devicePath);
    requireThat(!inProjects([root, target], lexicalDevice) && !inProjects([root, target], fs.realpathSync(lexicalDevice)),
      '共享 ACM HOME 必须使用外置设备 TOML', 'CONFIG_TRUST');
    requireTrustedConfiguration(device, lexicalDevice);
  }
  // Reject interior redirects even when the shared root itself was approved.
  const physicalFile = path.join(target, path.basename(file));
  const state = fs.lstatSync(physicalFile, { throwIfNoEntry: false });
  if (allowMissingCommon && !state) return physicalFile;
  requireThat(state?.isFile(),
    'ACM config.toml 必须是独立的实体文件', 'CONFIG_TRUST');
  if (root !== target) requireTrustedConfiguration(device, file, physicalFile);
  return physicalFile;
}

export function requireExecutableOutsideWorkspace(device, ...files) {
  const roots = projectBoundaries(device);
  requireThat(files.every(file => !inProjects(roots, file)), '引擎入口不能来自受管工作区；请使用操作者信任的 PATH 或设备入口', 'CONFIG_TRUST');
}

export function normalizedInstruction(bytes, limit = 8192) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r\n/g, '\n').trim();
  requireThat(text && Buffer.byteLength(text) <= limit && !text.includes('\0') && !secretText.test(text), '指令为空、过大或含疑似密钥');
  return text;
}

export function assemblyAssets(device) {
  const trust = file => requireTrustedConfiguration(device, file);
  const readReference = (kind, relative) => {
    requireThat(own(device.roots, kind), `设备未指向既有 ${kind} 来源`, 'ASSEMBLY_REFERENCE');
    const root = device.roots[kind];
    requireTrustedPath(device, true, [root]);
    const canonical = path.join(root, relative);
    trust(canonical);
    const bytes = readAsset(root, relative);
    if (kind === 'instructions') normalizedInstruction(bytes); // Validate only. Launch keeps the original text.
    return { canonical, body: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes),
      approval: own(device.instructionApprovals, relative) ? device.instructionApprovals[relative] : undefined };
  };
  const locateSkill = (id, addStamp) => {
    const matches = [];
    for (const kind of ['personal', 'third-party']) {
      const dir = device.roots?.[`skills-${kind}`];
      if (!dir) continue;
      requireTrustedPath(device, true, [dir]);
      const names = fs.readdirSync(dir).filter(name => name.toLowerCase() === id);
      requireThat(!names.length || (names.length === 1 && names[0] === id), '可信技能库含同名目录冲突', 'ASSET_CONFLICT');
      const folder = path.join(dir, id), file = path.join(folder, 'SKILL.md');
      addStamp(folder);
      if (!names.length) continue;
      requireTrustedPath(device, true, [folder]);
      requireThat(fs.lstatSync(file, { throwIfNoEntry: false })?.isFile(), '可信技能库条目缺少 SKILL.md', 'ASSEMBLY_REFERENCE');
      trust(file);
      addStamp(file);
      matches.push({ kind, file });
    }
    requireThat(matches.length < 2, '自研与第三方技能库中存在同一 ID', 'ASSET_CONFLICT');
    return matches[0];
  };
  const sourceRoot = key => {
    if (!own(device.roots, key)) return null;
    const dir = device.roots[key];
    requireTrustedPath(device, true, [dir]);
    return dir;
  };
  return { trust, readReference, locateSkill, sourceRoot };
}

export function prepare(policy, device, context, { ambient, home, configRoot, configurationSources = [], inspectNativeSources = true, entryRoot = false, checkNativeMcp } = {}) {
  // Validate the device before interpreting local path data.
  const selection = resolveSelection(policy, device, { ...context, alias: null, platform: process.platform });
  requireThat(context.engine, '装配需要明确 --engine', 'ENGINE_REQUIRED');
  const workspace = workspaceForSelection(device, context);
  const isCodex = context.engine === 'codex';
  const projectRoots = projectBoundaries(device);
  const projectOwns = (file) => inProjects(projectRoots, file);
  const contents = new Map(Object.entries(isCodex ? {} : generatedConfig(context.engine))
    .map(([name, data]) => [name, Buffer.from(data)]));
  const environment = ambient ?? process.env;
  const codexRoot = environment.CODEX_HOME ?? path.join(home ?? (process.platform === 'win32' ? environment.USERPROFILE : environment.HOME) ?? '/', '.codex');
  const nativeStateRoot = isCodex && entryRoot ? codexRoot : undefined;
  const assemblyOptions = { assembly: selection.assembly, ...assemblyAssets(device),
    checkNativeMcp,
    configurationSources: [...configurationSources, ...Object.values(device.roots ?? {}), ...(configRoot ? [configRoot] : [])],
    approveSkillLink: (root, directory, candidate) => approvedSkillLink(device, root, directory, candidate),
    trust: file => requireTrustedPath(device, false, [file], nativeStateRoot),
    trustDirectory: dir => requireTrustedPath(device, true, [dir], nativeStateRoot),
    trustExecutable: file => requireExecutableOutsideWorkspace(device, file, fs.realpathSync(file)) };
  const native = isCodex ? prepareCodexNative(workspace, { ambient, home, projectOwns,
    profile: context.codexProfile ?? context.entryProfile, assemblyOptions, entrySetsProfile: Boolean(context.entryProfile), entrySetsRoot: entryRoot }) : null;
  const pollution = inspectNativeSources ? contamination(context.engine, workspace, ambient, home) : [];
  const { version, explicit, limitations } = adapterInfo(context.engine);
  const files = [...contents].map(([name, bytes]) => ({ name, sha256: hash(bytes), bytes: bytes.length })).sort((a, b) => a.name.localeCompare(b.name, 'en'));
  const blocks = [...selection.issues, ...(native?.issues ?? [])];
  if (!isCodex && hasAssemblyRequests(selection.assembly)) {
    for (const [kind, rows] of [['MCP', selection.assembly.mcp], ['Hook', selection.assembly.hooks.selection ?? []]]) {
      for (const row of rows.filter(item => item.required)) blocks.push(`${process.platform}/${context.engine} 缺少必需 ${kind} ${row.id} 的原生会话适配`);
    }
  }
  const { hooks } = selection;
  const instructions = { fragments: [], target: null, activation: 'none' };
  const official = native ? { mode: 'preserve-native-discovery', liveAccountEquivalence: 'not-tested',
    names: codexBundled, namesEvidence: 'synthetic-offline-stock-not-current-catalog' } : {
    pi: { bundled: 'not-verified', extensionSkills: 'extension-discovery-off', installed: 'not-migrated' },
    claude: { bundled: 'not-verified', officialPlugins: 'managed-policy-may-apply', installed: 'not-migrated' },
    dsh: { bundled: 'not-verified', upstream: 'disabled-in-island-profile', installed: 'not-migrated' },
  }[context.engine];
  const snapshot = { ...selection, hooks, instructions, workspace, files, issues: blocks, pollution, official, ...(native ? { native: { ...native.view, status: blocks.length ? 'blocked' : native.view.status } } : {}),
    limitations, version, explicit };
  // Digest binds generated bytes and effective selections. Native discovery notes are advisory.
  const digest = hash(JSON.stringify({ context: selection.context, workspace, items: selection.items, hooks, tools: selection.tools, skillConfig: selection.skillConfig, instructions, files, version, native: snapshot.native, assembly: selection.assembly,
    launch: mergeLaunchVariableLayers(selectedEnvLayers(policy,
      context.acmEnvs ?? (context.acmProfile === undefined ? [] : [context.acmProfile]))) }));
  // Windows keeps TEMP below USERPROFILE. Protect all actual sources and the native state root.
  const nativeRoots = !native?.envOverrides ? [] : process.platform === 'win32'
    ? [native.view.root, path.join(native.home, '.agents'), path.join(os.userInfo().homedir, '.agents'), ...Object.values(device.roots ?? {})]
    : [native.view.root, canonicalDirectory(native.home, '原生 HOME')];
  return { view: { ...snapshot, digest }, contents, native, roots: [...new Set(nativeRoots)] };
}

export function doctor(policy, device, context, options) {
  const { view } = options.plan ?? prepare(policy, device, context, options);
  let engine;
  try {
    const { version, expected, compatible } = probeVersion(device, context.engine, {
      ...options, nativeCodex: process.platform === 'win32' && context.engine === 'codex',
      check: (...files) => requireExecutableOutsideWorkspace(device, ...files),
    });
    engine = { version, expected, compatible };
  } catch (error) {
    engine = { compatible: false, code: error instanceof AcmError ? error.code : 'ENGINE_PROBE' };
    view.issues.push(error instanceof AcmError ? error.message : '隔离探测失败');
  }
  if (view.native && view.issues.length) view.native.status = 'blocked';
  return { ...view, engine };
}

export function compare(current, desired) {
  const before = new Map((current?.files ?? []).map((entry) => [entry.name, entry.sha256]));
  const after = new Map(desired.files.map((entry) => [entry.name, entry.sha256]));
  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  const a = new Map((current?.items ?? []).map(({ id, mode }) => [id, mode]));
  const b = new Map(desired.items.map(({ id, mode }) => [id, mode]));
  const h1 = new Map((current?.hooks ?? []).map((hook) => [hook.id, JSON.stringify(hook)]));
  const h2 = new Map((desired.hooks ?? []).map((hook) => [hook.id, JSON.stringify(hook)]));
  const result = { previous: current?.digest ?? null, desired: desired.digest, issues: desired.issues,
    hooks: [...new Set([...h1.keys(), ...h2.keys()])].sort().filter((id) => h1.get(id) !== h2.get(id)),
    files: keys.filter((key) => before.get(key) !== after.get(key)).map((name) => ({ name, change: !before.has(name) ? 'add' : !after.has(name) ? 'remove' : 'modify' })),
    modes: [...new Set([...a.keys(), ...b.keys()])].sort().filter((id) => a.get(id) !== b.get(id)).map((id) => ({ id, from: a.get(id) ?? null, to: b.get(id) ?? null })) };
  if (current?.assembly || desired.assembly) result.assembly = current && !current.assembly
    ? { previous: 'unrecorded' } : compareAssembly(current?.assembly, desired.assembly);
  return result;
}
