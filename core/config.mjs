import fs from 'node:fs';
import path from 'node:path';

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
export const isCodexProfile = (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value);
export const codexProfileOption = (token) => /^(?:--profile(?:=(.*))?|-p(?:(?:=)?(.+))?)$/.exec(token);
const portablePart = /^[a-zA-Z0-9._-]{1,96}$/;
const reserved = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
const identifier = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const isId = (id) => typeof id === 'string' && id.length <= 64 && identifier.test(id) && !reserved.test(id);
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
  object(policy, 'policy', ['version', 'registry', 'defaults', 'platforms', 'bots', 'projects', 'engines', 'hooks', 'instructions', 'tools', 'roles', 'roleSkills', 'workspaceSkills']);
  schema(policy.version === 1, 'policy.version');
  list(policy.engines, 'policy.engines', (engine) => engines.includes(engine));
  schema(policy.engines === undefined || policy.engines.length > 0, 'policy.engines 不能为空');
  const modeMap = (map) => indexed(map, '选择规则', (id) => own(policy.registry, id), (mode) => schema(modes.includes(mode), '模式'));
  const registeredLocations = new Set();
  indexed(policy.registry, 'registry', isId, (entry, id) => {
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
  indexed(values(policy.bots), 'bots', isId, modeMap);
  indexed(policy.projects, 'projects', isId, modeMap);
  indexed(values(policy.workspaceSkills), 'workspaceSkills', isId, modeMap);
  indexed(values(policy.roleSkills), 'roleSkills', (key) => key === 'default' || (Array.isArray(policy.roles) && policy.roles.includes(key)), modeMap);
  validateHooks(policy);
  validateInstructions(policy);
  indexed(values(policy.tools), 'tools', isId, (tool) => {
    object(tool, 'tool', ['kind', 'project', 'required']);
    schema(tool.kind === 'native-mcp' && own(policy.projects, tool.project) && typeof tool.required === 'boolean', 'tool kind/project/required');
  });
  return policy;
}
export function validateDevice(device, policy, { platform = device?.platform } = {}) {
  object(device, 'device', ['version', 'id', 'platform', 'roots', 'workspaces', 'aliases', 'engines', 'overrides', 'orca', 'hookDependencies', 'instructionApprovals', 'native']);
  schema(device.version === 1 && platforms.includes(device.platform) && device.platform === platform, 'device.version/platform 与当前设备不符');
  const localPath = (p) => isLocalPath(p, platform);
  if (own(device, 'id')) schema(isId(device.id), 'device.id');
  indexed(values(device.aliases), 'aliases', isId, (p) => schema(localPath(p), 'aliases 需要本机绝对路径'));
  indexed(values(device.instructionApprovals), 'instructionApprovals', (id) => own(policy.instructions, id),
    (digest) => schema(typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest), 'instructionApprovals 内容 SHA-256'));
  indexed(device.roots, 'roots', isId, (p) => schema(localPath(p), 'roots 需要本机绝对路径'));
  indexed(values(device.hookDependencies), 'hookDependencies', isId, (p) => schema(localPath(p), 'hookDependencies 需要本机绝对路径'));
  indexed(device.workspaces, 'workspaces', (id) => own(policy.projects, id), (ps) => {
    schema(Array.isArray(ps) && ps.length > 0, 'workspaces 需要非空路径列表');
    list(ps, 'workspaces 本机绝对路径', localPath);
  });
  indexed(values(device.engines), 'engines', (e) => engines.includes(e), (entry) => {
    object(entry, 'engine', ['executable', 'nodeEntry']);
    if (own(entry, 'executable')) schema(localPath(entry.executable), 'engine.executable 需要本机绝对路径');
    if (own(entry, 'nodeEntry')) schema(localPath(entry.nodeEntry) && /\.[cm]?js$/i.test(entry.nodeEntry) &&
      /^node(?:\.exe)?$/i.test(pathFor(platform).basename(entry.executable ?? '')), 'nodeEntry 需要绝对路径和显式 Node 可执行文件');
  });
  // Pi retains its explicit pilot. Codex always uses the caller's ordinary state root.
  indexed(values(device.native), 'native', (project) => own(device.workspaces, project), (bindings) => {
    requireThat(!own(bindings, 'codex'), '旧 device.native.<项目>.codex 已停用。先把旧平台指令登记、审阅并批准为 ACM 必需指令，再移除旧绑定；普通 Codex 使用当前账号的默认配置。见 docs/microbeam-migration.md', 'CODEX_MIGRATION');
    object(bindings, 'native engines', ['pi']);
    for (const binding of Object.values(bindings)) {
      object(binding, 'native binding', ['root']);
      schema(localPath(binding.root), 'native.root 需要本机绝对路径');
    }
  });
  indexed(values(device.overrides), 'overrides', (project) => own(policy.projects, project), (map) =>
    indexed(map, 'overrides mode', (id) => own(policy.registry, id), (mode) => schema(modes.includes(mode), 'overrides 模式')));
  indexed(values(device.orca), 'orca', (id) => /^[a-zA-Z0-9:._/-]{1,200}$/.test(id), (binding) => {
    object(binding, 'orca binding', ['workspace', 'project', 'bot', 'engines', 'role']);
    schema(localPath(binding.workspace) && own(device.workspaces, binding.project) && own(policy.bots, binding.bot), 'orca binding project/bot/workspace');
    if (own(binding, 'role')) schema(binding.role === 'default' || policy.roles?.includes(binding.role), 'orca binding.role');
    schema(Array.isArray(binding.engines) && binding.engines.length > 0, 'orca binding.engines');
    list(binding.engines, 'orca binding.engines', (e) => engines.includes(e));
  });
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
      object(p, 'hook profile', ['project', 'bot', 'engine', 'platform']);
      schema(own(policy.projects, p.project) && (!own(p, 'bot') || own(policy.bots, p.bot)) &&
        (!own(p, 'engine') || engines.includes(p.engine)) && (!own(p, 'platform') || platforms.includes(p.platform)), 'hook profile selector');
      schema(!engines.includes(hook.surface) || !p.engine || p.engine === hook.surface, 'hook 引擎与 profile 不匹配');
      const selector = [p.project, p.bot, p.engine, p.platform].join('|');
      schema(!selectors.has(selector), 'hook profile 重复');
      selectors.add(selector);
    }
  });
}

const instructionRanks = { platform: 1, bot: 2, project: 3, workspace: 4, role: 5, engine: 6, device: 7 };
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
    object(values(fragment.when), 'instruction.when', Object.keys(instructionRanks));
    const validators = { project: (p) => own(policy.projects, p), bot: (b) => own(policy.bots, b), workspace: isId, device: isId,
      role: (r) => r === 'default' || policy.roles?.includes(r), engine: (e) => engines.includes(e), platform: (p) => platforms.includes(p) };
    for (const [key, value] of Object.entries(values(fragment.when))) schema(validators[key](value), `instruction.when.${key}`);
  });
}

export function resolveSelection(policy, device, { project, bot, engine, role = 'default', alias = null, platform = device?.platform }) {
  validatePolicy(policy);
  validateDevice(device, policy, { platform });
  requireThat(own(policy.projects, project) && own(policy.bots, bot) && engines.includes(engine) && (role === 'default' || policy.roles?.includes(role)) &&
    (alias === null || own(device.aliases, alias)), '未知 project、bot、engine、role 或 workspace alias');
  requireThat(!policy.engines || policy.engines.includes(engine), '此业务策略未批准所选引擎，不能忽略仅对已批准引擎配置的必需能力', 'POLICY_ENGINE');
  const scopes = [
    ['defaults', policy.defaults], ['platform', policy.platforms?.[platform]], ['bot', policy.bots[bot]],
    ['project', policy.projects[project]], ['workspace', alias && policy.workspaceSkills?.[alias]],
    ['role', policy.roleSkills?.[role]], ['device', device.overrides?.[project]],
  ];
  const items = Object.entries(policy.registry).sort(([a], [b]) => a.localeCompare(b, 'en')).map(([id, entry]) => {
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
  const context = { project, bot, engine, platform, role, workspace: alias, device: device.id ?? null };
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
  const tools = Object.entries(values(policy.tools)).filter(([, tool]) => tool.project === project)
    .map(([id, tool]) => ({ id, ...tool, status: 'declared-not-verified' }));
  for (const tool of tools.filter(({ required }) => required)) issues.add(`必需工具 ${tool.id} 尚未验证会话装配；不启动或回退为缺少工具的会话`);
  return { context, items, hooks, instructions, tools, issues: [...issues].sort() };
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

export function readConfig(file, label) {
  try {
    const st = fs.statSync(file);
    requireThat(st.isFile() && st.size <= 256 * 1024, `${label} 必须是小型 JSON 文件`);
    const text = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(text);
    rejectDuplicateKeys(text, label);
    return parsed;
  } catch (error) {
    if (error instanceof AcmError) throw error;
    throw new AcmError('CONFIG', `无法读取有效的 ${label} JSON 文件`);
  }
}
