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
const profileOverrides = ['defaults', 'platforms', 'codex'];
const auditOverrides = [...profileOverrides, 'projects', 'roleSkills', 'workspaceSkills'];
const scopedProfileKeys = ['project', 'roles', 'defaultRole'];
const profileKeys = (policy) => own(policy, 'codexContracts') ? auditOverrides : profileOverrides;
function checkScopedProfile(row, policy) {
  requireThat(own(policy, 'codexContracts') || ![...scopedProfileKeys, ...auditOverrides.filter(key => !profileOverrides.includes(key))].some(key => own(row, key)),
    '普通 Profile 只叠加能力；旧项目/角色/工作区限制请在调用方或专用迁移策略中显式迁移，不能自动丢弃', 'ACM_PROFILE_SOURCE');
}

// Fail closed on both runtime and migration paths. Moving a legacy rule to a
// project/profile is a policy decision, not a mechanical drop of its selector.
export function rejectLegacyBot(value, where) {
  requireThat(!own(value, 'bot') && !own(value, 'bots'),
    `${where} 含旧 Bot 配置；请先对照旧覆盖和限制，显式迁移到项目/角色/Profile，Orca 仅映射到选定环境。见 docs/configuration.md`, 'BOT_MIGRATION');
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
  if (policy?.version === 2) {
    const { acmProfiles, ...shared } = policy;
    validateAssemblyLayer(shared, 'config.toml', true);
    indexed(values(acmProfiles), 'ACM Profile', isId, (layer, id) => {
      validateAssemblyLayer(layer, `profiles/${id}.toml`);
      mergeAssembly(shared, layer);
      mergeLaunchVariables(shared, layer);
    });
    return policy;
  }
  object(policy, 'policy', ['version', 'registry', 'defaults', 'platforms', 'projects', 'engines', 'hooks', 'instructions', 'tools', 'roles', 'roleSkills', 'workspaceSkills', 'codexContracts', 'acmProfiles', 'skills', 'codex']);
  schema(policy.version === 1, 'policy.version');
  list(policy.engines, 'policy.engines', (engine) => engines.includes(engine));
  schema(policy.engines === undefined || policy.engines.length > 0, 'policy.engines 不能为空');
  const modeMap = (map) => indexed(map, '选择规则', (id) => own(policy.registry, id), (mode) => schema(modes.includes(mode), '模式'));
  const registeredLocations = new Set();
  indexed(values(policy.registry), 'registry', isId, (entry, id) => {
    object(entry, `registry.${id}`, ['description', 'source', 'files', 'requires', 'conflicts', 'projects', 'platforms', 'engines']);
    schema(typeof entry.description === 'string' && entry.description.trim() && entry.description.length <= 512 && !/[\x00-\x1f\x7f]/.test(entry.description), `${id}.description`);
    object(entry.source, `${id}.source`, ['root', 'path', 'kind']);
    schema(isId(entry.source.root) && isRelative(entry.source.path), `${id}.source`);
    if (own(entry.source, 'kind')) schema(['personal', 'third-party', 'legacy', 'external'].includes(entry.source.kind), `${id}.source.kind`);
    const location = `${entry.source.root}/${entry.source.path}`.toLowerCase();
    requireThat(!registeredLocations.has(location), `来源冲突：${id} 和另一稳定 ID 使用同一来源`, 'SOURCE_CONFLICT');
    registeredLocations.add(location);
    list(entry.files, `${id}.files`, isRelative);
    schema(new Set((entry.files ?? []).map((p) => p.toLowerCase())).size === (entry.files ?? []).length, `${id}.files 大小写冲突`);
    for (const key of ['requires', 'conflicts']) list(entry[key], `${id}.${key}`, (other) => other !== id && own(policy.registry, other));
    list(entry.projects, `${id}.projects`, (p) => own(policy.projects, p));
    list(entry.platforms, `${id}.platforms`, (p) => platforms.includes(p));
    list(entry.engines, `${id}.engines`, (e) => engines.includes(e));
  });
  modeMap(values(policy.defaults));
  indexed(values(policy.platforms), 'platforms', (key) => platforms.includes(key), modeMap);
  indexed(values(policy.projects), 'projects', isId, modeMap);
  indexed(values(policy.workspaceSkills), 'workspaceSkills', isId, modeMap);
  indexed(values(policy.roleSkills), 'roleSkills', (key) => key === 'default' || (Array.isArray(policy.roles) && policy.roles.includes(key)), modeMap);
  validateHooks(policy);
  validateInstructions(policy);
  validateSkillConfig(policy.skills);
  if (own(policy, 'codex')) {
    schema(policy.engines?.length === 1 && policy.engines[0] === 'codex' && !policy.codexContracts &&
      !policy.skills && !Object.keys(values(policy.registry)).length, '独立 Codex 装配需要单一引擎和独立技能目录');
    validateAssembly(policy.codex);
  }
  indexed(values(policy.acmProfiles), 'acmProfiles', isId, (selection) => {
    rejectLegacyBot(selection, 'ACM Profile');
    checkScopedProfile(selection, policy);
    object(selection, 'ACM Profile', [...scopedProfileKeys, 'skills', 'layer']);
    validateSkillConfig(selection.skills);
    if (own(selection, 'layer')) {
      rejectLegacyBot(selection.layer, 'ACM Profile 覆盖');
      checkScopedProfile(selection.layer, policy);
      object(selection.layer, 'ACM Profile 共享选择覆盖', profileKeys(policy));
      if (own(selection.layer, 'codex')) {
        schema(own(policy, 'codex') && record(selection.layer.codex), 'Codex 差异需要共享配置');
        validateAssembly(mergeProfile(policy.codex, selection.layer.codex));
      }
    }
    schema(!policy.codex || !selection.skills, '独立 Codex 装配不能混用 skills.config');
    if (own(policy, 'codexContracts')) schema(own(policy.projects, selection.project), 'Codex 迁移 Profile 需要绑定已登记的审计项目');
    list(selection.roles, 'ACM Profile 角色', (role) => role === 'default' || policy.roles?.includes(role));
    schema(selection.roles === undefined || selection.roles.length > 0, 'ACM Profile 角色不得为空');
    if (own(selection, 'defaultRole')) schema((selection.defaultRole === 'default' || policy.roles?.includes(selection.defaultRole)) &&
      (!selection.roles || selection.roles.includes(selection.defaultRole)), 'ACM Profile 默认角色未经登记');
  });
  validateCodexContracts(policy);
  indexed(values(policy.tools), 'tools', isId, (tool) => {
    object(tool, 'tool', ['kind', 'project', 'required']);
    schema(tool.kind === 'native-mcp' && own(policy.projects, tool.project) && typeof tool.required === 'boolean', 'tool kind/project/required');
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
  indexed(values(device.instructionApprovals), 'instructionApprovals', (id) =>
    policy.version === 2 ? isRelative(id) && id.endsWith('.md') : own(policy.instructions, id),
    (digest) => schema(typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest), 'instructionApprovals 内容 SHA-256'));
  indexed(values(device.roots), 'roots', isId, (p) => schema(localPath(p), 'roots 需要本机绝对路径'));
  indexed(values(device.hookDependencies), 'hookDependencies', isId, (p) => schema(localPath(p), 'hookDependencies 需要本机绝对路径'));
  list(device.allowedWorkspaces, '普通基线授权需要本机绝对路径', localPath);
  indexed(values(device.workspaces), 'workspaces', (id) => own(policy.projects, id), (ps) => {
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
  // Pi retains its explicit pilot. Codex always uses the caller's ordinary state root.
  indexed(values(device.native), 'native', (project) => own(device.workspaces, project), (bindings) => {
    requireThat(!own(bindings, 'codex'), '旧 device.native.<项目>.codex 已停用。先把旧平台指令登记、审阅并批准为 ACM 必需指令，再移除旧绑定；普通 Codex 使用当前账号的默认配置。见 docs/platform-migration.md', 'CODEX_MIGRATION');
    object(bindings, 'native engines', ['pi']);
    for (const binding of Object.values(bindings)) {
      object(binding, 'native binding', ['root']);
      schema(localPath(binding.root), 'native.root 需要本机绝对路径');
    }
  });
  indexed(values(device.overrides), 'overrides', (project) => own(policy.projects, project), (map) =>
    indexed(map, 'overrides mode', (id) => own(policy.registry, id), (mode) => schema(modes.includes(mode), 'overrides 模式')));
  // `orca` is an adapter-owned optional mapping, not authorization or a core input.
  return device;
}

const hookEvents = Object.freeze({
  orca: ['agent.launch.before', 'agent.prompt.before', 'agent.tool.before', 'agent.tool.after', 'workspace.create.before', 'workspace.create.after'],
  codex: ['SessionStart', 'PreToolUse', 'PostToolUse', 'Stop'],
  pi: ['session_start', 'before_agent_start', 'tool_call', 'tool_result'],
  claude: ['SessionStart', 'PreToolUse', 'PostToolUse', 'Stop'],
  dsh: ['tool/call', 'tool/result'],
  git: ['pre-commit', 'commit-msg', 'pre-push'],
});
function validateHooks(policy) {
  const registered = new Set();
  indexed(values(policy.hooks), 'hooks', isId, (hook, id) => {
    object(hook, `hooks.${id}`, ['source', 'version', 'surface', 'event', 'scope', 'order', 'profiles', 'conflicts', 'dependencies', 'approval', 'timeoutMs', 'onFailure', 'required']);
    object(hook.source, 'hook.source', ['root', 'path', 'kind']);
    schema(isId(hook.source.root) && isRelative(hook.source.path) && ['personal', 'third-party', 'external'].includes(hook.source.kind), 'hook.source');
    const key = `${hook.source.root}/${hook.source.path}`.toLowerCase();
    requireThat(!registered.has(key), `Hook 来源冲突：${id}`, 'SOURCE_CONFLICT');
    registered.add(key);
    schema(typeof hook.version === 'string' && /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]{1,48})?$/.test(hook.version), 'hook.version');
    schema(own(hookEvents, hook.surface) && hookEvents[hook.surface].includes(hook.event), 'hook.surface/event 必须是同一作用面的原生名称');
    schema((hook.surface === 'git' ? ['repository'] : hook.surface === 'orca' ? ['workspace'] : ['workspace', 'session']).includes(hook.scope), 'hook.scope');
    schema(Number.isInteger(hook.order) && hook.order >= 0 && hook.order <= 10000, 'hook.order');
    schema(Number.isInteger(hook.timeoutMs) && hook.timeoutMs >= 1 && hook.timeoutMs <= (hook.surface === 'orca' ? 2000 : 120000), 'hook.timeoutMs');
    schema(hook.approval === 'manual' && typeof hook.required === 'boolean' && ['deny', 'pass'].includes(hook.onFailure) && (!hook.required || hook.onFailure === 'deny'), 'hook 审批/必需失败策略不一致');
    list(hook.conflicts, 'hook.conflicts', (other) => other !== id && own(policy.hooks, other));
    list(hook.dependencies, 'hook.dependencies', isId);
    schema(Array.isArray(hook.profiles) && hook.profiles.length >= 1 && hook.profiles.length <= 32, 'hook.profiles');
    const selectors = new Set();
    for (const p of hook.profiles) {
      rejectLegacyBot(p, `Hook ${id} 选择器`);
      object(p, 'hook profile', ['project', 'engine', 'platform']);
      schema((!own(p, 'project') || own(policy.projects, p.project)) && (!own(p, 'engine') || engines.includes(p.engine)) &&
        (!own(p, 'platform') || platforms.includes(p.platform)), 'hook profile selector');
      schema(!engines.includes(hook.surface) || !p.engine || p.engine === hook.surface, 'hook 引擎与 profile 不匹配');
      const selector = [p.project, p.engine, p.platform].join('|');
      schema(!selectors.has(selector), 'hook profile 重复');
      selectors.add(selector);
    }
  });
}

function validateSkillConfig(skills) {
  if (skills === undefined) return;
  object(skills, 'skills', ['config']);
  schema(Array.isArray(skills.config) && skills.config.length <= 256, 'skills.config 需要 path/enabled 行数组');
  for (const row of skills.config) {
    object(row, 'skills.config', ['path', 'enabled']);
    schema(typeof row.path === 'string' && row.path.length <= 4096 && (row.path.endsWith('/SKILL.md') || (process.platform === 'win32' && row.path.endsWith('\\SKILL.md'))) && !/[\x00-\x1f\x7f]/.test(row.path) &&
      (isLocalPath(row.path, process.platform) || isRelative(row.path) || (row.path.startsWith('@') && isRelative(row.path.slice(1)))) && typeof row.enabled === 'boolean', 'skills.config 必须是 SKILL.md 路径和布尔 enabled');
  }
}
const record = (entry) => entry !== null && typeof entry === 'object' && !Array.isArray(entry);
function mergeProfile(base, overlay) {
  if (!record(base) || !record(overlay)) return overlay;
  return Object.fromEntries([...new Set([...Object.keys(base), ...Object.keys(overlay)])].map((key) => [key,
    own(overlay, key) ? mergeProfile(own(base, key) ? base[key] : undefined, overlay[key]) : base[key]]));
}

function validateAssembly(data) {
  object(data, 'codex', ['instructions', 'skills', 'participants', 'mcp', 'settings', 'nativeRefs',
    'dependencies', 'selectedSkills', 'hooks', 'hookSource', 'workflows']);
  object(data.instructions, 'codex.instructions', ['common', 'user', 'developer']);
  const text = value => typeof value === 'string' && value.trim() && !value.includes('\0');
  const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
  schema(text(data.instructions.common) && Object.values(data.instructions).every(text), 'codex.instructions');
  object(data.settings, 'codex.settings', ['model_reasoning_summary', 'personality', 'plan_mode_reasoning_effort',
    'approvals_reviewer', 'service_tier', 'sandbox_mode', 'agents', 'features', 'plugins', 'history', 'otel',
    'sandbox_workspace_write', 'model', 'model_reasoning_effort', 'memories']);
  indexed(data.nativeRefs, 'codex.nativeRefs', text, ref => schema(text(ref), 'native reference'));
  const dependencies = rows => indexed(rows, 'codex.dependencies', isRelative, hash => schema(digest(hash), 'dependency digest'));
  dependencies(data.dependencies);
  const paths = new Set();
  indexed(data.skills, 'codex.skills', isId, row => {
    object(row, 'codex skill', ['path', 'mode', 'sha256', 'sidecarSha256', 'disabledPaths']);
    schema(isLocalPath(row.path, 'linux') && row.path.endsWith('/SKILL.md') && !paths.has(row.path) &&
      ['inherit', 'visible', 'explicit', 'disabled'].includes(row.mode) && digest(row.sha256) &&
      (!own(row, 'sidecarSha256') || digest(row.sidecarSha256)), 'codex skill');
    paths.add(row.path);
    list(row.disabledPaths, 'codex disabled paths', file => isLocalPath(file, 'linux') && file.endsWith('/SKILL.md'));
    schema(row.mode === 'disabled' ? row.disabledPaths?.includes(row.path) : !own(row, 'disabledPaths'), 'codex skill mode and native rules');
  });
  list(data.selectedSkills, 'codex.selectedSkills', id => own(data.skills, id) && ['visible', 'explicit'].includes(data.skills[id].mode));
  indexed(data.participants, 'codex.participants', text, (row, name) => {
    object(row, 'participant', ['source', 'name', 'description', 'model', 'model_reasoning_effort', 'sandbox_mode', 'developer_instructions']);
    schema(row.name === name && text(row.developer_instructions) && isRelative(row.source) &&
      row.source.startsWith('agents/') && row.source.endsWith('.toml'), 'participant source or instructions');
  });
  indexed(values(data.workflows), 'codex.workflows', isId, row => {
    object(row, 'workflow', ['entrypoints', 'participants', 'dependencies', 'activation']);
    dependencies(row.dependencies);
    schema(row.activation === 'explicit' && row.entrypoints?.length && row.participants?.length, 'workflow activation');
    list(row.entrypoints, 'workflow entrypoint', file => own(row.dependencies, file));
    list(row.participants, 'workflow participant', id => own(data.participants, id));
  });
  indexed(data.mcp, 'codex.mcp', text, row => {
    object(row, 'MCP server', ['enabled', 'command', 'args', 'env_vars', 'environmentRefs', 'startup_timeout_sec']);
    schema(text(row.command) && Array.isArray(row.args) && row.args.every(text), 'MCP command');
    list(row.env_vars, 'MCP env_vars', text);
    indexed(values(row.environmentRefs), 'MCP environmentRefs', text, ref => schema(text(ref), 'MCP reference'));
  });
  if (own(data, 'hooks') || own(data, 'hookSource')) {
    schema(['hooks.json', 'config.toml'].includes(data.hookSource), 'codex.hookSource');
    indexed(data.hooks, 'codex.hooks', text, groups => {
      schema(Array.isArray(groups) && groups.length > 0, 'hook groups');
      for (const group of groups) {
        object(group, 'hook group', ['matcher', 'hooks']);
        schema(Array.isArray(group.hooks) && group.hooks.length &&
          group.hooks.every(hook => hook?.type === 'command' && text(hook.command)), 'command hook');
      }
    });
  }
}

function validateCodexContracts(policy) {
  if (!own(policy, 'codexContracts')) return;
  schema(policy.engines?.length === 1 && policy.engines[0] === 'codex' && !Object.keys(values(policy.registry)).length,
    'Codex 等价核对仅继承原生技能，不能同时声明增删规则或其他引擎');
  const projects = new Set();
  indexed(policy.codexContracts, 'codexContracts', isId, (entry) => {
    object(entry, 'Codex 原生等价合同', ['projects', 'sourceRoot', 'selected', 'visible', 'explicit', 'disabled', 'nativeHooks', 'workflows', 'agents', 'mcp', 'projectMcp']);
    list(entry.projects, '合同项目', (p) => own(policy.projects, p) && !projects.has(p));
    schema(entry.projects?.length > 0 && isId(entry.sourceRoot), 'Codex 原生等价合同的项目或源根无效');
    entry.projects.forEach((p) => projects.add(p));
    const catalog = new Set();
    for (const field of ['visible', 'explicit', 'disabled']) {
      list(entry[field], `合同技能 ${field}`, (id) => isId(id) && !catalog.has(id));
      schema(Array.isArray(entry[field]), `合同必须明确列出 ${field}`);
      entry[field].forEach((id) => catalog.add(id));
    }
    list(entry.selected, '旧选择集', (id) => entry.visible.includes(id) || entry.explicit.includes(id));
    schema(entry.selected?.length > 0, '旧选择集不得为空');
    const pairs = new Set();
    schema(Array.isArray(entry.nativeHooks) && entry.nativeHooks.length <= 64, 'nativeHooks');
    for (const hook of entry.nativeHooks) {
      object(hook, '原生 Hook 依赖', ['event', 'path', 'count']);
      const key = `${hook.event}/${hook.path}`;
      schema(/^[A-Z][A-Za-z]{2,31}$/.test(hook.event ?? '') && isRelative(hook.path) && /^hooks\/[a-z0-9_]+\.py$/.test(hook.path) && !pairs.has(key) &&
        Number.isInteger(hook.count) && hook.count >= 1 && hook.count <= 32, '原生 Hook 事件/脚本/登记数量');
      pairs.add(key);
    }
    list(entry.workflows, '原生 Workflow 入口', (p) => isRelative(p) && p.startsWith('shared/') && p.endsWith('.md'));
    list(entry.agents, '原生 Workflow 参与者', (p) => isRelative(p) && p.startsWith('agents/') && p.endsWith('.toml'));
    const serverId = (id) => typeof id === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(id);
    list(entry.mcp, '必需原生 MCP', serverId);
    indexed(values(entry.projectMcp), '项目特定 MCP', (p) => entry.projects.includes(p), (ids) =>
      list(ids, '项目特定 MCP ID', (id) => serverId(id) && !entry.mcp?.includes(id)));
  });
  const count = Object.keys(values(policy.projects)).length;
  schema(count > 0 && projects.size === count, '每个项目须唯一绑定 Codex 等价合同');
}

const instructionRanks = { platform: 1, project: 3, workspace: 4, role: 5, engine: 6, device: 7 };
function validateInstructions(policy) {
  list(policy.roles, 'roles', isId);
  const paths = new Set();
  indexed(values(policy.instructions), 'instructions', isId, (fragment, id) => {
    object(fragment, `instructions.${id}`, ['source', 'when', 'order', 'slot', 'conflicts', 'requiresNative']);
    object(fragment.source, 'instruction.source', ['root', 'path', 'kind']);
    schema(isId(fragment.source.root) && isRelative(fragment.source.path) && /\.md$/i.test(fragment.source.path) &&
      ['personal', 'third-party', 'external'].includes(fragment.source.kind), 'instruction.source');
    const sourceKey = `${fragment.source.root}/${fragment.source.path}`.toLowerCase();
    requireThat(!paths.has(sourceKey), `指令重复来源：${id}`, 'SOURCE_CONFLICT');
    paths.add(sourceKey);
    if (own(fragment, 'slot')) schema(isId(fragment.slot), 'instruction.slot');
    if (own(fragment, 'order')) schema(Number.isInteger(fragment.order) && fragment.order >= 0 && fragment.order <= 10000, 'instruction.order');
    if (own(fragment, 'requiresNative')) schema(typeof fragment.requiresNative === 'boolean', 'instruction.requiresNative');
    list(fragment.conflicts, 'instruction.conflicts', (other) => other !== id && own(policy.instructions, other));
    rejectLegacyBot(fragment.when, `指令 ${id} 选择器`);
    object(values(fragment.when), 'instruction.when', Object.keys(instructionRanks));
    const validators = { project: (p) => own(policy.projects, p), workspace: isId, device: isId,
      role: (r) => r === 'default' || policy.roles?.includes(r), engine: (e) => engines.includes(e), platform: (p) => platforms.includes(p) };
    for (const [key, value] of Object.entries(values(fragment.when))) schema(validators[key](value), `instruction.when.${key}`);
  });
}

export function resolveSelection(policy, device, selection) {
  rejectLegacyBot(selection, '选择参数');
  let { project, engine, role, alias = null, platform = device?.platform, acmProfile } = selection;
  validatePolicy(policy);
  if (device) validateDevice(device, policy, { platform });
  if (policy.version === 2) {
    requireThat(project === undefined && (role === undefined || role === 'default'), '装配配置只接受 ACM env 和引擎选择', 'ASSEMBLY_SCOPE');
    const names = selection.acmEnvs ?? (acmProfile === undefined ? [] : [acmProfile]);
    requireThat(names.every(name => own(policy.acmProfiles, name)), '指定的 ACM env 不存在', 'ACM_PROFILE');
    requireThat(engine === undefined || engines.includes(engine), '未知引擎');
    const assembly = mergeAssemblyLayers(selectedEnvLayers(policy, names));
    const context = { ...(engine && { engine }), ...(platform && { platform }), workspace: alias, device: device?.id ?? null,
      ...(acmProfile && { acmProfile }), ...(names.length > 1 && { acmEnvs: names }) };
    return { context, assembly, items: [], hooks: [], instructions: [], tools: [], skillConfig: { shared: [], profile: [] }, issues: [] };
  }
  const sharedSkillConfig = policy.skills?.config ?? [];
  let environmentSkillConfig = [];
  if (acmProfile !== undefined) {
    requireThat(project === undefined && own(policy.acmProfiles, acmProfile),
      'ACM env 仅接受存在的文件名且不能与 --project 并用；Codex 原生 -p 是独立选项', 'ACM_PROFILE');
    const profile = policy.acmProfiles[acmProfile];
    environmentSkillConfig = profile.skills?.config ?? [];
    if (profile.layer) {
      // Each named layer is relative to the shared baseline. Do not revalidate
      // siblings against a baseline already changed by the selected layer.
      policy = validatePolicy(mergeProfile({ ...policy, acmProfiles: {} }, profile.layer));
      if (profile.project) requireThat(own(policy.projects, profile.project), '迁移 Profile 不能更改自己的审计项目引用', 'ACM_PROFILE');
    }
    project = profile.project;
    role ??= profile.defaultRole ?? (profile.roles ? 'default' : undefined);
    requireThat(!profile.roles || profile.roles.includes(role), '所选角色未在此 ACM Profile 获准', 'ACM_PROFILE_ROLE');
  }
  if (role === undefined && (project !== undefined || policy.roles?.length)) role = 'default';
  requireThat(!own(policy, 'codexContracts') || (project !== undefined && (engine === undefined || engine === 'codex')),
    'Codex 专用迁移策略必须选择审计项目或其迁移 Profile；不能回退到普通基线', 'CODEX_AUDIT_SCOPE');
  requireThat((project === undefined || own(policy.projects, project)) && (engine === undefined || engines.includes(engine)) &&
    (role === undefined || role === 'default' || policy.roles?.includes(role)) && (alias === null || own(device?.aliases, alias)), '未知 project、engine、role 或 workspace alias');
  requireThat(!engine || !policy.engines || policy.engines.includes(engine), '此业务策略未批准所选引擎，不能忽略仅对已批准引擎配置的必需能力', 'POLICY_ENGINE');
  const scopes = [
    ['defaults', policy.defaults], ['platform', policy.platforms?.[platform]],
    ['project', project !== undefined && policy.projects?.[project]], ['workspace', alias && policy.workspaceSkills?.[alias]],
    ['role', policy.roleSkills?.[role]], ['device', project !== undefined && device?.overrides?.[project]],
  ];
  const items = Object.entries(values(policy.registry)).sort(([a], [b]) => a.localeCompare(b, 'en')).map(([id, entry]) => {
    let mode = 'disabled', origin = 'default-off';
    for (const [scope, rules] of scopes) if (own(rules, id)) { mode = rules[id]; origin = scope; }
    const restriction = [['projects', project], ['platforms', platform], ['engines', engine]]
      .find(([key, value]) => own(entry, key) && !entry[key].includes(value))?.[0];
    return { id, description: entry.description, mode: restriction ? 'disabled' : mode, origin: restriction ?? origin };
  });
  const selected = new Map(items.filter(({ mode }) => mode !== 'disabled').map((item) => [item.id, item]));
  const issues = new Set(), done = new Set(), visiting = new Set();
  const visit = (id) => {
    if (visiting.has(id)) { issues.add(`依赖环：${[...visiting, id].join(' → ')}`); return; }
    if (done.has(id)) return;
    visiting.add(id);
    const item = selected.get(id), entry = policy.registry[id];
    for (const required of entry.requires ?? []) {
      if (!selected.has(required)) issues.add(`${id} 缺少已启用的依赖 ${required}`);
      else {
        if (item.mode === 'universal' && selected.get(required).mode !== 'universal') issues.add(`${id} 自动可用，但依赖 ${required} 不是自动可用`);
        visit(required);
      }
    }
    for (const conflict of entry.conflicts ?? []) if (selected.has(conflict)) issues.add(`能力冲突：${[id, conflict].sort().join(' / ')}`);
    visiting.delete(id);
    done.add(id);
  };
  for (const id of selected.keys()) visit(id);
  const context = { ...(project === undefined ? {} : { project }), ...(engine === undefined ? {} : { engine }),
    ...(platform === undefined ? {} : { platform }), ...(role === undefined ? {} : { role }), workspace: alias, device: device?.id ?? null,
    ...(acmProfile ? { acmProfile } : {}) };
  const hooks = Object.entries(values(policy.hooks)).filter(([, hook]) =>
    (!engines.includes(hook.surface) || hook.surface === engine) && hook.profiles.some((p) =>
      Object.entries(p).every(([k, v]) => context[k] === v)))
    .map(([id, hook]) => ({ id, ...hook, status: 'declared-not-executed' })).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id, 'en'));
  const hookIds = new Set(hooks.map((h) => h.id)), slots = new Map();
  for (const hook of hooks) {
    const slot = `${hook.surface}/${hook.scope}/${hook.event}/${hook.order}`;
    if (slots.has(slot)) issues.add(`Hook 事件顺序冲突：${slots.get(slot)} / ${hook.id}`);
    slots.set(slot, hook.id);
    for (const id of hook.conflicts ?? []) if (hookIds.has(id)) issues.add(`Hook 冲突：${[hook.id, id].sort().join(' / ')}`);
    if (hook.required) issues.add(`必需 Hook ${hook.id} 尚不支持执行；拒绝降级`);
  }
  const instructions = Object.entries(values(policy.instructions)).filter(([, instruction]) =>
    Object.entries(values(instruction.when)).every(([k, v]) => context[k] === v)).map(([id, instruction]) => ({ id, ...instruction,
    layer: Math.max(0, ...Object.keys(values(instruction.when)).map((k) => instructionRanks[k])) }))
    .sort((a, b) => a.layer - b.layer || (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id, 'en'));
  const instructionIds = new Set(instructions.map((i) => i.id)), instructionSlots = new Map();
  for (const instruction of instructions) {
    if (instruction.slot) {
      if (instructionSlots.has(instruction.slot)) issues.add(`指令作用槽冲突：${instructionSlots.get(instruction.slot)} / ${instruction.id}`);
      instructionSlots.set(instruction.slot, instruction.id);
    }
    for (const id of instruction.conflicts ?? []) if (instructionIds.has(id)) issues.add(`指令冲突：${[instruction.id, id].sort().join(' / ')}`);
  }
  const contract = Object.entries(values(policy.codexContracts)).find(([, entry]) => entry.projects.includes(project));
  const tools = Object.entries(values(policy.tools)).filter(([, tool]) => tool.project === project)
    .map(([id, tool]) => ({ id, ...tool, status: 'declared-not-verified' }));
  for (const tool of tools.filter(({ required }) => required)) issues.add(`必需工具 ${tool.id} 尚未验证会话装配；不启动或回退为缺少工具的会话`);
  return { context, items, hooks, instructions, tools, ...(policy.codex ? { codex: policy.codex } : {}),
    skillConfig: { shared: sharedSkillConfig, profile: environmentSkillConfig }, ...(contract ? { codexContract: { id: contract[0], ...contract[1], mcp: [...(contract[1].mcp ?? []), ...(contract[1].projectMcp?.[project] ?? [])] } } : {}), issues: [...issues].sort() };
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
  const raw = validatePolicy(input.version === 2 ? common : input);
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
    if (raw.version === 2) {
      const { description, ...layer } = row;
      validatePolicy({ ...raw, acmProfiles: { [id]: layer } });
      // Display metadata is kept outside the policy used for plans and runtime checks.
      const label = configDescription(description);
      if (label) profileDescriptions[id] = label;
      return [id, layer];
    }
    checkScopedProfile(row, raw);
    requireThat(!own(row, 'id'), `ACM Profile ${id} 以文件名为唯一逻辑名称；移除重复的内部 id`, 'ACM_PROFILE_SOURCE');
    object(row, `ACM env ${id}`, ['version', ...scopedProfileKeys, 'skills', ...profileKeys(raw)]);
    requireThat(row.version === undefined || row.version === 1, `ACM Profile ${id} 版本不支持`, 'ACM_PROFILE_SOURCE');
    const { version, skills, project, roles, defaultRole, ...layer } = row;
    const selection = { ...(project === undefined ? {} : { project }), ...(roles === undefined ? {} : { roles }),
      ...(defaultRole === undefined ? {} : { defaultRole }), ...(skills === undefined ? {} : { skills }),
      ...(Object.keys(layer).length ? { layer } : {}) };
    if (own(raw, 'codexContracts')) requireThat(own(raw.projects, selection.project), `迁移 Profile ${id} 引用的审计项目不存在`, 'ACM_PROFILE_SOURCE');
    return [id, selection];
  }
  const profiles = Object.fromEntries(tomlNames.flatMap(name => {
    const file = path.join(folder, name);
    try {
      requireThat(!legacy.includes(name.replace(/\.toml$/, '.json')), 'Profile 存在同名旧 JSON', 'CONFIG_MIGRATION');
      const entry = readProfile(file);
      if (listInvalid && raw.version !== 2) validatePolicy({ ...raw, acmProfiles: Object.fromEntries([entry]) });
      profileFiles.push(file);
      return [entry];
    } catch (error) {
      if (!listInvalid || selected.length) throw error;
      profileErrors.push({ file: name, code: error instanceof AcmError ? error.code : 'IO' });
      return [];
    }
  }));
  requireThat(raw.version === 2 || (requested?.length ?? selected.length) <= 1,
    'Legacy audit policies accept one ACM env per invocation.', 'ACM_PROFILE_SOURCE');
  return { policy: validatePolicy({ ...raw, acmProfiles: profiles }), profileFiles, profileErrors, commonDescription, profileDescriptions };
}

const userParser = fileURLToPath(new URL('./acm-toml.py', import.meta.url));
export function readUserConfig(file, label) {
  requireThat(path.extname(file) === '.toml', `${label} 使用 TOML；旧 JSON 请输入 scripts/migrate-acm-config.mjs 转换，不再作为启动配置`, 'CONFIG_MIGRATION');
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
