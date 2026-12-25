import fs from 'node:fs';
import { pythonCommand } from './host.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { mergeAssembly, mergeAssemblyLayers, mergeLaunchVariables, selectedEnvLayers, validateAssemblyLayer, validateLaunchVariables } from './assembly.mjs';

export const engines = ['codex', 'pi', 'claude', 'dsh'];
export const platforms = ['linux', 'darwin', 'win32'];
export const modes = ['universal', 'explicit', 'disabled'];
export const own = (object, key) => Object.hasOwn(object ?? {}, key);
export const values = (object) => object ?? {};
export class AcmError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
export function requireThat(value, message, code = 'INVALID') {
  if (!value) throw new AcmError(code, message);
}
// Fail closed on both runtime and migration paths. Moving a legacy rule to a
// project/profile is a policy decision, not a mechanical drop of its selector.
export function rejectLegacyBot(value, where) {
  requireThat(!own(value, 'bot') && !own(value, 'bots'),
    `${where} 含旧 Bot 配置；请先对照旧覆盖和限制，迁移到命名 env，Orca 仅映射到选定环境。见 docs/configuration.md`, 'BOT_MIGRATION');
}
const userHome = env => process.platform === 'win32' ? env.USERPROFILE || env.HOME || '' : env.HOME || env.USERPROFILE || '';
export function defaultPolicyPath(env = process.env) {
  const root = env.ACM_CONFIG_DIR || path.join(userHome(env), '.agents/acm');
  requireThat(path.isAbsolute(root), 'ACM 配置根必须是本机绝对路径', 'CONFIG_TRUST');
  return path.join(root, 'config.toml');
}
export function hasCommonPolicy(file) {
  if (fs.lstatSync(file, { throwIfNoEntry: false })) return true;
  const root = path.dirname(file);
  if (fs.lstatSync(root, { throwIfNoEntry: false })?.isSymbolicLink()) {
    requireThat(fs.existsSync(root), 'The ACM env config root is a broken link.', 'CONFIG_TRUST');
  }
  return false;
}
export function defaultDevicePath(policyPath, { explicit = false, env = process.env } = {}) {
  const local = path.join(env.XDG_CONFIG_HOME || path.join(userHome(env), '.config'), 'acm', 'device.toml');
  const root = path.dirname(policyPath);
  // Retain the adjacent device file for explicit, physical legacy roots.
  const adjacent = path.join(root, 'device.toml');
  const physical = fs.existsSync(root) && fs.realpathSync(root) === root;
  const device = env.ACM_DEVICE_FILE || ((explicit || env.ACM_CONFIG_DIR) && physical && fs.existsSync(adjacent) ? adjacent : local);
  requireThat(path.isAbsolute(device), '设备 TOML 必须使用本机绝对路径', 'CONFIG_TRUST');
  return device;
}
const portablePart = /^[a-zA-Z0-9._-]{1,96}$/;
const reserved = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
const identifier = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const isId = (id) => typeof id === 'string' && id.length <= 64 && identifier.test(id) && !reserved.test(id);
export const configDescription = value =>
  typeof value === 'string' && /^[ -~]{1,160}$/.test(value) ? value.trim() || undefined : undefined;
export const isRelative = (p) => typeof p === 'string' && p.length <= 220 && p.split('/').every((s) =>
  portablePart.test(s) && s !== '.' && s !== '..' && !s.endsWith('.') && !reserved.test(s));
export const pathFor = (platform) => platform === 'win32' ? path.win32 : path.posix;
export function isLocalPath(p, platform) {
  if (typeof p !== 'string' || p.length > 4096 || /[\u0000-\u001f\u007f]/.test(p)) return false;
  if (platform === 'win32') return /^[a-z]:[\\/]/i.test(p) && !/[:*?"<>|]/.test(p.slice(2)) &&
    p.slice(3).split(/[\\/]/).every((part) => !part || (!reserved.test(part) && !/[. ]$/.test(part)));
  return p.startsWith('/') && !p.startsWith('//');
}
function schema(condition, where) { requireThat(condition, `配置无效：${where}`); }
function object(value, where, allowed) {
  schema(value !== null && typeof value === 'object' && !Array.isArray(value), where);
  if (allowed) schema(Object.keys(value).every((key) => allowed.includes(key)), `${where} 含未知字段`);
}
function list(value, where, predicate) {
  if (value === undefined) return;
  schema(Array.isArray(value) && value.length <= 128 && new Set(value).size === value.length && value.every(predicate), where);
}
function indexed(objectValue, where, predicate, visit) {
  object(objectValue, where);
  schema(Object.keys(objectValue).length <= 256, `${where} 条目过多`);
  for (const [id, value] of Object.entries(objectValue)) {
    schema(predicate(id), `${where} 标识符`);
    visit(value, id);
  }
}
export function validatePolicy(policy) {
  rejectLegacyBot(policy, '共享配置');
  const { acmProfiles, ...shared } = policy ?? {};
  validateAssemblyLayer(shared, 'config.toml', true);
  indexed(values(acmProfiles), 'ACM Profile', isId, (layer, id) => {
    validateAssemblyLayer(layer, `profiles/${id}.toml`);
    mergeAssembly(shared, layer);
    mergeLaunchVariables(shared, layer);
  });
  return policy;
}
export function validateDevice(device, policy, { platform = device?.platform } = {}) {
  object(device, 'device', ['version', 'id', 'platform', 'roots', 'workspaces', 'aliases', 'engines', 'overrides', 'orca', 'hookDependencies', 'instructionApprovals', 'native', 'acmProfiles', 'allowedWorkspaces', 'policyRoot', 'launchAgentKeys', 'win32DailyEnv']);
  schema(device.version === 1 && platforms.includes(device.platform) && device.platform === platform, 'device.version/platform 与当前设备不符');
  const localPath = (p) => isLocalPath(p, platform);
  if (own(device, 'policyRoot')) schema(localPath(device.policyRoot), 'policyRoot 需要预先核对的本机实体目录');
  if (own(device, 'launchAgentKeys')) validateLaunchVariables(device.launchAgentKeys, 'device.launchAgentKeys', true);
  if (own(device, 'id')) schema(isId(device.id), 'device.id');
  indexed(values(device.aliases), 'aliases', isId, (p) => schema(localPath(p), 'aliases 需要本机绝对路径'));
  indexed(values(device.instructionApprovals), 'instructionApprovals', (id) => isRelative(id) && id.endsWith('.md'),
    (digest) => schema(typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest), 'instructionApprovals 内容 SHA-256'));
  indexed(values(device.roots), 'roots', isId, (p) => schema(localPath(p), 'roots 需要本机绝对路径'));
  indexed(values(device.hookDependencies), 'hookDependencies', isId, (p) => schema(localPath(p), 'hookDependencies 需要本机绝对路径'));
  list(device.allowedWorkspaces, '普通基线授权需要本机绝对路径', localPath);
  indexed(values(device.workspaces), 'workspaces', isId, (ps) => {
    schema(Array.isArray(ps) && ps.length > 0, 'workspaces 需要非空路径列表');
    list(ps, 'workspaces 本机绝对路径', localPath);
  });
  indexed(values(device.acmProfiles), '本机 ACM Profile 授权', isId, (paths) => {
    schema(Array.isArray(paths) && paths.length > 0, 'ACM Profile 授权需要本机工作区集合');
    list(paths, 'ACM Profile 授权需要本机绝对路径', localPath);
  });
  indexed(values(device.engines), 'engines', (e) => engines.includes(e), (entry) => {
    object(entry, 'engine', ['executable', 'nodeEntry']);
    if (own(entry, 'executable')) schema(localPath(entry.executable), 'engine.executable 需要本机绝对路径');
    if (own(entry, 'nodeEntry')) schema(localPath(entry.nodeEntry) && /\.[cm]?js$/i.test(entry.nodeEntry) &&
      /^node(?:\.exe)?$/i.test(pathFor(platform).basename(entry.executable ?? '')), 'nodeEntry 需要绝对路径和显式 Node 可执行文件');
  });
  // `orca` is an adapter-owned optional mapping, not authorization or a core input.
  return device;
}

const record = entry => entry !== null && typeof entry === 'object' && !Array.isArray(entry);

export function resolveSelection(policy, device, selection) {
  rejectLegacyBot(selection, '选择参数');
  const { engine, alias = null, platform = device?.platform, acmProfile } = selection;
  validatePolicy(policy);
  if (device) validateDevice(device, policy, { platform });
  const names = selection.acmEnvs ?? (acmProfile === undefined ? [] : [acmProfile]);
  requireThat(names.every(name => own(policy.acmProfiles, name)), '指定的 ACM env 不存在', 'ACM_PROFILE');
  requireThat(engine === undefined || engines.includes(engine), '未知引擎');
  const assembly = mergeAssemblyLayers(selectedEnvLayers(policy, names));
  const context = { ...(engine && { engine }), ...(platform && { platform }), workspace: alias, device: device?.id ?? null,
    ...(acmProfile && { acmProfile }), ...(names.length > 1 && { acmEnvs: names }) };
  return { context, assembly, items: [], hooks: [], instructions: [], tools: [], skillConfig: { shared: [], profile: [] }, issues: [] };
}

function rejectDuplicateKeys(text, label) {
  // JSON.parse already proved the grammar; this pass finds keys before JSON's last-value-wins behavior can hide them.
  const containers = [];
  for (const token of text.matchAll(/"(?:[^"\\]|\\[\s\S])*"|[{}\[\]]/g)) {
    const part = token[0];
    if (part === '{') containers.push(new Set());
    else if (part === '[') containers.push(null);
    else if (part === '}' || part === ']') containers.pop();
    else if (/^\s*:/.test(text.slice(token.index + part.length))) {
      const keys = containers.at(-1), key = JSON.parse(part);
      requireThat(!keys.has(key), `${label} JSON 有重复键（来源/规则冲突）`, 'CONFIG_DUPLICATE');
      keys.add(key);
    }
  }
}

export function loadPolicy(file, { profile, profiles: requested, allProfiles = false, listInvalid = false, allowMissingCommon = false } = {}) {
  const input = allowMissingCommon && !fs.lstatSync(file, { throwIfNoEntry: false })
    ? { version: 2 }
    : readUserConfig(file, 'policy');
  requireThat(!own(input, 'acmProfiles'), '共享 TOML 不再内联 acmProfiles；请使用同目录 profiles/<id>.toml', 'ACM_PROFILE_SOURCE');
  // Descriptions are display metadata and do not enter plans or digests.
  const { description, ...common } = input;
  const raw = validatePolicy(common);
  const commonDescription = configDescription(description);
  const selected = requested?.length ? [...new Set(requested)] : profile === undefined ? [] : [profile];
  if (!selected.length && !allProfiles) return { policy: raw, profileFiles: [], commonDescription };
  requireThat(selected.every(isId), '指定的 ACM env 名称无效', 'ACM_PROFILE_SOURCE');
  const missing = name => `ACM env does not exist: ${name}.`;
  const folder = path.join(path.dirname(file), 'profiles');
  let directory;
  try { directory = fs.lstatSync(folder); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!directory) {
    requireThat(!selected.length, missing(selected[0]), 'ACM_PROFILE_SOURCE');
    return { policy: raw, profileFiles: [], commonDescription };
  }
  requireThat(directory.isDirectory(), 'profiles/ 必须是实体目录', 'ACM_PROFILE_SOURCE');
  for (const name of selected) {
    requireThat(!fs.lstatSync(path.join(folder, `${name}.json`), { throwIfNoEntry: false }),
      '指定的 ACM env 存在同名旧 JSON，请先完成迁移并归档旧文件', 'CONFIG_MIGRATION');
  }
  const names = selected.length ? selected.map(name => `${name}.toml`) : fs.readdirSync(folder).sort();
  const legacy = names.filter(name => name.endsWith('.json'));
  requireThat(listInvalid || !legacy.length, 'profiles/ 存在旧 JSON，请先一次性迁移，不能混用旧、新环境文件', 'CONFIG_MIGRATION');
  const tomlNames = names.filter((name) => name.endsWith('.toml'));
  requireThat(tomlNames.length <= 64, 'profiles/ 最多列出 64 个 TOML 环境文件', 'ACM_PROFILE_SOURCE');
  const profileFiles = [], profileErrors = legacy.map(file => ({ file, code: 'CONFIG_MIGRATION' }));
  const profileDescriptions = Object.create(null);
  function readProfile(file) {
    const id = path.basename(file, '.toml'), st = fs.lstatSync(file, { throwIfNoEntry: false });
    requireThat(st, missing(id), 'ACM_PROFILE_SOURCE');
    requireThat(isId(id) && st.isFile() && st.nlink === 1, 'ACM env 文件名无效或文件是链接/特殊类型', 'ACM_PROFILE_SOURCE');
    const row = readUserConfig(file, `ACM env ${id}`);
    rejectLegacyBot(row, `ACM env ${id}`);
    const { description, ...layer } = row;
    validatePolicy({ ...raw, acmProfiles: { [id]: layer } });
    // Display metadata is kept outside the policy used for plans and runtime checks.
    const label = configDescription(description);
    if (label) profileDescriptions[id] = label;
    return [id, layer];
  }
  const profiles = Object.fromEntries(tomlNames.flatMap(name => {
    const file = path.join(folder, name);
    try {
      requireThat(!legacy.includes(name.replace(/\.toml$/, '.json')), 'Profile 存在同名旧 JSON', 'CONFIG_MIGRATION');
      const entry = readProfile(file);
      profileFiles.push(file);
      return [entry];
    } catch (error) {
      if (!listInvalid || selected.length) throw error;
      profileErrors.push({ file: name, code: error instanceof AcmError ? error.code : 'IO' });
      return [];
    }
  }));
  return { policy: validatePolicy({ ...raw, acmProfiles: profiles }), profileFiles, profileErrors, commonDescription, profileDescriptions };
}

const userParser = fileURLToPath(new URL('./acm-toml.py', import.meta.url));
export function readUserConfig(file, label) {
  requireThat(path.extname(file) === '.toml', `${label} 使用 TOML；请按 docs/configuration.md 迁移旧配置`, 'CONFIG_MIGRATION');
  let bytes;
  try {
    const st = fs.statSync(file);
    requireThat(st.isFile() && st.size <= 512 * 1024, `${label} 必须是小型 TOML 文件`, 'CONFIG_TOML');
    bytes = fs.readFileSync(file);
  } catch (error) {
    if (error instanceof AcmError) throw error;
    throw new AcmError('CONFIG_TOML', `无法读取 ${label} TOML 文件`);
  }
  return parseUserToml(bytes, label);
}

export function parseUserToml(bytes, label) {
  requireThat(bytes.length <= 512 * 1024, `${label} TOML 文件超限`, 'CONFIG_TOML');
  const python = pythonCommand();
  const result = spawnSync(python, ['-IBS', userParser], { input: bytes, encoding: 'utf8', timeout: 1800, maxBuffer: 1024 * 1024,
    cwd: path.parse(process.execPath).root, windowsHide: true });
  if (result.status === 0) return JSON.parse(result.stdout);
  if (result.status === 2) {
    const { line, column, duplicate } = JSON.parse(result.stdout);
    throw new AcmError(duplicate ? 'CONFIG_DUPLICATE' : 'CONFIG_TOML', `${label} TOML 第 ${line} 行、第 ${column} 列：${duplicate ? '键或表重复定义' : '语法无效'}`);
  }
  if (result.status === 3) throw new AcmError('CONFIG_TOML', `${label} TOML 包含不能使用的数据类型、无效编码或超限`);
  throw new AcmError('CONFIG_TOML_RUNTIME', '解析本机 ACM 配置需 Python 3.11+ 的 tomllib');
}

const tomlQuoted = value => JSON.stringify(value).replaceAll('\x7f', '\\u007f');
const tomlKey = value => /^[a-zA-Z0-9_-]+$/.test(value) ? value : tomlQuoted(value);
export function tomlLiteral(value) {
  if (typeof value === 'string') return tomlQuoted(value);
  if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return String(value);
  if (Array.isArray(value)) return `[${value.map(tomlLiteral).join(', ')}]`;
  if (record(value)) return `{ ${Object.entries(value).map(([name, entry]) => `${tomlKey(name)} = ${tomlLiteral(entry)}`).join(', ')} }`;
  throw new AcmError('CONFIG_MIGRATION', '配置包含 TOML 不支持的空值或其他类型');
}

// One-time legacy migration and synthetic fixture output only; users edit TOML directly.
export function encodeToml(data) {
  const lines = [];
  function emit(obj, prefix) {
    if (prefix) lines.push(`[${prefix}]`);
    for (const [name, value] of Object.entries(obj)) if (!record(value)) {
      const encoded = tomlLiteral(value);
      lines.push(Array.isArray(value) && encoded.length > 140 ? `${tomlKey(name)} = [\n${value.map(item => `  ${tomlLiteral(item)},`).join('\n')}\n]` : `${tomlKey(name)} = ${encoded}`);
    }
    lines.push('');
    for (const [name, value] of Object.entries(obj)) if (record(value)) emit(value, prefix ? `${prefix}.${tomlKey(name)}` : tomlKey(name));
  }
  emit(data, '');
  return `${lines.join('\n').trim()}\n`;
}

export function parseConfigJson(text, label) {
  try {
    const parsed = JSON.parse(text);
    rejectDuplicateKeys(text, label);
    return parsed;
  } catch (error) {
    if (error instanceof AcmError) throw error;
    throw new AcmError('CONFIG', `无法读取有效的 ${label} JSON 文件`);
  }
}

export function readConfig(file, label) {
  try {
    const st = fs.statSync(file);
    requireThat(st.isFile() && st.size <= 256 * 1024, `${label} 必须是小型 JSON 文件`);
    return parseConfigJson(fs.readFileSync(file, 'utf8'), label);
  } catch (error) {
    if (error instanceof AcmError) throw error;
    throw new AcmError('CONFIG', `无法读取有效的 ${label} JSON 文件`);
  }
}
