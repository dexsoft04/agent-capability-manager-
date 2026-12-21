#!/usr/bin/env node
// One-time preparation for an explicitly sanitized export. No runtime import,
// native calls, writes to the export, or copy of the approval ledger.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { AcmError, encodeToml, own, readConfig, readUserConfig, requireThat } from '../core/config.mjs';
import { isCodexProfile } from '../core/adapters.mjs';
import { canProjectAgent, canProjectStdio } from '../core/codex-selection.mjs';
import { namedHookCommands, verifyNativeHooks } from '../core/codex-hooks.mjs';

const check = (ok, message) => requireThat(ok, message, 'MIGRATION_INPUT');
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const digest = data => createHash('sha256').update(data).digest('hex');
const exists = file => fs.lstatSync(file, { throwIfNoEntry: false });
const table = value => value && typeof value === 'object' && !Array.isArray(value);
const records = value => Object.entries(value ?? {});
const list = (value, predicate) => Array.isArray(value) && value.length <= 128 &&
  value.every(item => typeof item === 'string' && predicate(item)) && new Set(value.map(item => item.toLowerCase())).size === value.length;

function validateDecision(raw) {
  const allowed = ['version', 'nativeProfiles', 'instructions', 'mcp', 'hooks', 'protectedHooks', 'subagents'];
  check(table(raw) && raw.version === 1 && Object.keys(raw).every(key => allowed.includes(key)), '迁出演练清单格式无效');
  const { version, ...fields } = raw;
  const decision = Object.fromEntries(allowed.slice(1).map(key => [key, own(fields, key) ? fields[key] : []]));
  for (const [key, names] of records(decision)) {
    check(list(names, ['nativeProfiles', 'instructions'].includes(key) ? isCodexProfile : id => idPattern.test(id)), `无效或重复的迁出清单 ${key}`);
  }
  check(decision.instructions.every(name => decision.nativeProfiles.includes(name)), '指令迁出必须引用已盘点原生命名层');
  check(!decision.hooks.some(id => decision.protectedHooks.some(other => other.toLowerCase() === id.toLowerCase())), '可选 Hook 与强制保留项冲突');
  return decision;
}

const keyForEvent = event => event.replace(/[A-Z]/g, (letter, index) => (index ? '_' : '') + letter.toLowerCase());

export function planNativeMigration(input, decisionInput) {
  const decision = validateDecision(decisionInput);
  check(path.isAbsolute(input) && fs.realpathSync(input) === input && input.startsWith('/tmp/'),
    '输入必须是 /tmp 下的脱敏实体导出目录');
  check(fs.readdirSync(input).filter(file => file.endsWith('.config.toml')).every(file =>
    decision.nativeProfiles.includes(file.slice(0, -'.config.toml'.length))), '导出中的每个原生命名层都必须在 nativeProfiles 中盘点');
  const source = new Map(), assets = new Map(), actions = [], inventory = [];
  const note = (kind, id, status, reason) => inventory.push({ kind, id, status, reason });
  function read(relative, required = false) {
    const file = path.join(input, relative), st = exists(file);
    if (!st && !required) return undefined;
    check(st?.isFile() && st.nlink === 1 && fs.realpathSync(file) === file && st.size <= 512 * 1024, '固定格式输入缺失或经过链接');
    const hash = digest(fs.readFileSync(file));
    const data = file.endsWith('.json') ? readConfig(file, '原生 Hook 导出') : readUserConfig(file, '原生 TOML 导出');
    check(hash === digest(fs.readFileSync(file)), '脱敏输入在读取期间发生变化');
    source.set(relative, { sha256: hash, data });
    return data;
  }
  const configs = new Map(['config.toml', ...decision.nativeProfiles.map(id => `${id}.config.toml`)].map(file => [file, read(file, true)]));
  const standalone = read('hooks.json');
  for (const data of configs.values()) {
    for (const key of ['mcp_servers', 'agents', 'hooks', 'skills']) check(!own(data, key) || table(data[key]), `原生字段 ${key} 无法盘点`);
  }
  if (standalone) check(table(standalone.hooks) && !own(standalone.hooks, 'state'), '原生 hooks.json 格式无效');

  const serviceRows = [...configs].flatMap(([file, data]) => records(data.mcp_servers).map(([id, row]) => ({ file, id, row })));
  const projectedServices = Object.create(null);
  for (const id of decision.mcp) {
    const candidates = serviceRows.filter(row => row.id.toLowerCase() === id.toLowerCase());
    check(candidates.length === 1 && candidates[0].id === id, `MCP ${id} 的来源缺失、重复或大小写冲突`);
    const { file, row } = candidates[0];
    check(canProjectStdio(row) && row.required !== true && row.enabled !== false, `MCP ${id} 无受支持的可选 stdio 装配方式`);
    projectedServices[id] = row;
    actions.push({ op: 'remove-mcp', file, id });
    note('mcp', id, 'stage', 'session-stdio');
  }
  if (decision.mcp.length) assets.set('mcp/config.toml', encodeToml({ mcp_servers: projectedServices }));
  for (const { id, row } of serviceRows) {
    if (!decision.mcp.includes(id)) note('mcp', id, 'retain-native', row?.required === true ? 'required' : canProjectStdio(row) ? 'not-selected' : 'no-equivalent-stdio-parameter');
  }

  const roleDir = path.join(input, 'agents'), roleDirectory = exists(roleDir);
  check(!roleDirectory || (roleDirectory.isDirectory() && fs.realpathSync(roleDir) === roleDir), 'agents 输入目录无效');
  const roles = (roleDirectory ? fs.readdirSync(roleDir).sort() : []).filter(name => /^[a-zA-Z0-9][\w.-]*\.toml$/.test(name))
    .map(name => {
      const file = `agents/${name}`, definition = read(file, true);
      check(typeof definition.name === 'string' && idPattern.test(definition.name), '原生角色缺少有效 name');
      return { file, definition, id: definition.name };
    });
  const registered = [...configs.values()].flatMap(config => records(config.agents).filter(([, value]) => table(value)).map(([key]) => key));
  for (const id of decision.subagents) {
    const matches = roles.filter(row => row.id.toLowerCase() === id.toLowerCase());
    check(matches.length === 1 && matches[0].id === id && !registered.some(name => name.toLowerCase() === id.toLowerCase()),
      `角色 ${id} 缺少唯一可搬迁的自动发现定义`);
    const { definition, file } = matches[0];
    check(canProjectAgent(definition) && !['default', 'worker', 'explorer'].includes(id.toLowerCase()), `角色 ${id} 含未支持的权限/运行设置或原生名称`);
    assets.set(`subagents/${id}.toml`, encodeToml(definition));
    actions.push({ op: 'retire-agent-file', file });
    note('subagent', id, 'stage', 'session-config-file');
  }
  for (const { id } of roles) if (!decision.subagents.includes(id)) note('subagent', id, 'retain-native', 'not-selected');
  for (const id of registered) note('subagent', id, 'retain-native', 'existing-config-registration');

  const hookSources = new Map([...configs].map(([file, data]) => [file, data.hooks ?? {}]));
  if (standalone) hookSources.set('hooks.json', standalone.hooks);
  const hooks = [...hookSources].flatMap(([file, data]) => namedHookCommands(data).map(row => ({ ...row, file })));
  const findHook = id => {
    const candidates = hooks.filter(row => row.id.toLowerCase() === id.toLowerCase());
    check(candidates.length === 1 && candidates[0].id === id, `Hook ${id} 缺少唯一可核对的脚本定义`);
    return candidates[0];
  };
  for (const id of decision.protectedHooks) check(hooks.some(row => row.id === id), `强制保留的 Hook ${id} 未找到`);
  const groupsByFile = new Map();
  for (const id of decision.hooks) {
    const { file, event, group, index } = findHook(id);
    check(['config.toml', 'hooks.json'].includes(file) && group.hooks.length === 1 && group.hooks[0].onFailure !== 'block',
      `Hook ${id} 处于命名层、多处理器分组或声明了强制阻断，保留原生`);
    try {
      verifyNativeHooks([{ file, data: { [event]: [group] }, optional: true }], {});
    } catch (error) {
      if (error.code !== 'NATIVE_HOOK_REVIEW_REQUIRED') throw error;
    }
    if (!groupsByFile.has(file)) groupsByFile.set(file, Object.create(null));
    const groups = groupsByFile.get(file);
    groups[event] ??= hookSources.get(file)[event].map(() => ({ hooks: [] }));
    groups[event][index] = group;
    actions.push({ op: 'vacate-hook-slot', file, event, group: index, handler: 0, trustKeySuffix: `:${keyForEvent(event)}:${index}:0` });
    note('hook', id, 'stage', 'native-review-required');
  }
  for (const [file, hooks] of groupsByFile) assets.set(`hooks/${file}`,
    file.endsWith('.json') ? JSON.stringify({ hooks }, null, 2) + '\n' : encodeToml({ hooks }));
  for (const { id } of hooks) if (!decision.hooks.includes(id)) note('hook', id, 'retain-native',
    decision.protectedHooks.includes(id) ? 'protected' : 'not-selected');
  const unidentified = [...hookSources.values()].flatMap(data => records(data).filter(([key]) => key !== 'state')
    .flatMap(([, groups]) => Array.isArray(groups) ? groups.flatMap(group => Array.isArray(group?.hooks) ? group.hooks : []) : [])).length - hooks.length;
  if (unidentified) note('hook', null, 'retain-native', `unclassified-handlers:${unidentified}`);

  for (const name of decision.instructions) {
    const file = `${name}.config.toml`, text = configs.get(file).developer_instructions;
    check(typeof text === 'string' && text.trim() && !text.includes('\0') && Buffer.byteLength(text) <= 8192, `指令 ${name} 缺失或超出投递边界`);
    assets.set(`instructions/${name}.md`, text);
    actions.push({ op: 'remove-developer-instructions', file });
    note('instruction', name, 'stage', 'exact-bytes-local-approval-required');
  }

  for (const [kind, reason] of [
    ['identity-and-policy', 'preserve-native-home-approval-managed-settings-and-history'],
    ['skill', 'no-discovery-parameter-for-undiscovered-skill'],
    ['workflow', 'no-standalone-markdown-activation-parameter'],
    ['rules', 'no-equivalent-user-agents-file-selector'],
  ]) note(kind, null, 'retain-native', reason);

  return { assets, report: { version: 1, stagedOnly: true, inventory, actions,
    inputs: Object.fromEntries([...source].map(([file, { sha256 }]) => [file, sha256])),
    outputs: Object.fromEntries([...assets].map(([file, body]) => [file, digest(body)])) } };
}

function main() {
  const [input, mapFile, ...extra] = process.argv.slice(2);
  check(input && mapFile && !extra.length, '用法 node scripts/stage-codex-native-migration.mjs 脱敏导出目录 清单.json');
  const map = path.resolve(mapFile), st = exists(map);
  check(map.startsWith('/tmp/') && st?.isFile() && st.nlink === 1 && fs.realpathSync(map) === map, '迁出清单必须是 /tmp 下实体文件');
  const { report, assets } = planNativeMigration(path.resolve(input), readConfig(map, '迁出决策'));
  const directory = fs.mkdtempSync('/tmp/acm-native-migration-');
  try {
    for (const [file, body] of [...assets, ['migration.json', JSON.stringify(report, null, 2) + '\n']]) {
      const target = path.join(directory, file);
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      fs.writeFileSync(target, body, { flag: 'wx', mode: 0o600 });
    }
    console.log(JSON.stringify({ directory, ...report }));
  } catch (error) {
    fs.rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  try { main(); } catch (error) {
    console.error(JSON.stringify({ error: error instanceof AcmError ? error.message : '离线迁出演练未完成' }));
    process.exitCode = 2;
  }
}
