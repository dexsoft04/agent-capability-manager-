import { createHash } from 'node:crypto';
import path from 'node:path';
import { AcmError, own, requireThat } from './config.mjs';

export const codexHookEvents = new Set(['PreModelRequest', 'PostModelRequest', 'PreToolUse', 'PermissionRequest', 'PostToolUse',
  'PreCompact', 'PostCompact', 'SessionStart', 'SessionEnd', 'UserPromptSubmit', 'SubagentStart', 'SubagentStop', 'Stop', 'Interrupt']);
export const codexHookMatcherEvents = new Set(['PreToolUse', 'PermissionRequest', 'PostToolUse', 'PreCompact', 'PostCompact',
  'SessionStart', 'SessionEnd', 'SubagentStart', 'SubagentStop']);
const checked = (condition, reason) => requireThat(condition, reason, 'NATIVE_HOOKS');
const fields = (row, allowed) => row && typeof row === 'object' && !Array.isArray(row) &&
  Object.keys(row).every(key => allowed.includes(key));

const effectiveCommand = row => process.platform === 'win32'
  ? row.commandWindows ?? row.command_windows ?? row.command : row.command;

// Codex hashes each normalized handler with its event and effective matcher.
function declarationHash(event, matcher, row) {
  checked(fields(row, ['type', 'command', 'commandWindows', 'command_windows', 'timeout', 'async', 'statusMessage',
    'onFailure', 'includeWorkspaceRoots', 'additionalContextLimit']) && row.type === 'command' &&
    typeof row.command === 'string' && row.command.trim() && !row.command.includes('\0'), '必需 Hook 包含未验证的处理器定义');
  for (const key of ['commandWindows', 'command_windows', 'statusMessage'])
    checked(!own(row, key) || typeof row[key] === 'string', 'Hook 文本字段无效');
  for (const key of ['async', 'includeWorkspaceRoots'])
    checked(!own(row, key) || typeof row[key] === 'boolean', 'Hook 布尔字段无效');
  for (const key of ['timeout', 'additionalContextLimit'])
    checked(!own(row, key) || (Number.isSafeInteger(row[key]) && row[key] >= 0), 'Hook 数值字段无效');
  checked(!(own(row, 'commandWindows') && own(row, 'command_windows')) &&
    (!own(row, 'onFailure') || ['continue', 'block'].includes(row.onFailure)) &&
    !(row.onFailure === 'block' && (row.async || ['SessionEnd', 'PreModelRequest', 'PostModelRequest'].includes(event))),
    'Hook 阻断策略或字段存在冲突');
  const shortEvent = event === 'SessionEnd' || event === 'Interrupt';
  const timeout = Math.max(1, shortEvent ? Math.min(3, row.timeout ?? 1) : row.timeout ?? 600);
  const command = effectiveCommand(row);
  checked(command.trim() && !command.includes('\0'), 'Invalid effective hook command');
  const handler = { type: 'command', command, timeout, async: row.async ?? false };
  for (const key of ['statusMessage', 'onFailure']) if (own(row, key)) handler[key] = row[key];
  if (row.includeWorkspaceRoots) handler.includeWorkspaceRoots = true;
  if (own(row, 'additionalContextLimit')) {
    checked(event === 'SessionStart' && row.additionalContextLimit > 0 && row.additionalContextLimit <= 8000,
      'Unsupported native hook context limit');
    handler.additionalContextLimit = row.additionalContextLimit;
  }
  const ordered = Object.fromEntries(Object.entries(handler).sort(([a], [b]) => a < b ? -1 : 1));
  const identity = { event_name: event.replace(/[A-Z]/g, (letter, index) => (index ? '_' : '') + letter.toLowerCase()),
    hooks: [ordered], ...(matcher === undefined ? {} : { matcher }) };
  return { eventKey: identity.event_name, hash: 'sha256:' + createHash('sha256').update(JSON.stringify(identity)).digest('hex') };
}

export function verifyNativeHooks(sources, states) {
  const hooks = [], seen = new Set(), checkedKeys = new Set(), pending = [];
  for (const { file, data, keyFile = file, optional, reviewNativeMatcher } of sources) {
    checked(data && typeof data === 'object' && !Array.isArray(data), '原生 Hook 来源不能可靠解析');
    for (const [event, groups] of Object.entries(data)) {
      if (event === 'state') continue;
      checked(codexHookEvents.has(event) && Array.isArray(groups), '必需 Hook 事件或分组不受支持');
      for (const [groupIndex, group] of groups.entries()) {
        checked(fields(group, ['matcher', 'hooks']) && Array.isArray(group.hooks) &&
          (!own(group, 'matcher') || typeof group.matcher === 'string'), '原生 Hook 分组无效');
        const matcher = codexHookMatcherEvents.has(event) ? group.matcher : undefined;
        if (matcher !== undefined && !reviewNativeMatcher) {
          // Bound the accepted intersection of Rust and JavaScript regex syntax.
          // Permit literal dots and noncapturing groups, never backreferences or lookaround.
          const syntax = matcher.replaceAll('\\.', '.').replaceAll('(?:', '(');
          checked(matcher.length <= 160 && /^[\w. *+?^$|()-]*$/.test(syntax), '必需 Hook 的匹配器超出可核对范围');
          try { if (matcher !== '*') new RegExp(matcher); } catch { checked(false, '原生 Hook 匹配器无效'); }
        }
        for (const [index, row] of group.hooks.entries()) {
          const { eventKey, hash } = declarationHash(event, matcher, row);
          const key = `${keyFile}:${eventKey}:${groupIndex}:${index}`;
          const state = own(states, key) ? states[key] : undefined;
          checked(!seen.has(hash), `原生 Hook ${event} 存在重复注册`);
          seen.add(hash);
          checkedKeys.add(key);
          const enabled = state?.enabled === undefined || state.enabled === true;
          if (optional && enabled && state?.trusted_hash !== hash) {
            pending.push({ event, group: groupIndex, index, status: 'native-review-required' });
            continue;
          }
          checked(state?.trusted_hash === hash && enabled, `原生 Hook ${event} 缺少当前定义的信任或已禁用`);
          hooks.push({ event, source: file, group: groupIndex, index, status: 'native-trust-matched' });
        }
      }
    }
  }
  checked(hooks.length || pending.length, '目标入口没有可验证的必需原生 Hook');
  for (const key of Object.keys(states)) {
    // A stale user registration can otherwise disappear while the remaining hooks still pass.
    if (sources.some(({ file, keyFile = file, optional }) => !optional && key.startsWith(keyFile + ':'))) {
      checked(checkedKeys.has(key), '目标入口有失去原生注册的 Hook 信任记录');
    }
  }
  if (pending.length) {
    const error = new AcmError('NATIVE_HOOK_REVIEW_REQUIRED', '已选会话 Hook 缺少当前定义的信任；先在 Codex 原生界面审阅，退出后重新预览');
    error.review = pending;
    throw error;
  }
  return hooks;
}

export function namedHookCommands(data) {
  return Object.entries(data).flatMap(([event, groups]) => Array.isArray(groups) ? groups.flatMap((group, index) =>
    Array.isArray(group?.hooks) ? group.hooks.flatMap(row => {
      if (row?.type !== 'command') return [];
      const command = effectiveCommand(row);
      const unsafe = process.platform === 'win32' ? /[;&|<>`$%!\r\n]/ : /[;&|<>`$\\\r\n]/;
      if (typeof command !== 'string' || unsafe.test(command)) return [];
      const paths = (command.match(/"[^"]+"|'[^']+'|[^\s]+/g) ?? []).map(token => token.replace(/^["']|["']$/g, ''))
        .filter(file => path.isAbsolute(file) && /\.(?:py|sh|bash|js|mjs|ps1)$/i.test(file));
      if (paths.length !== 1) return [];
      return [{ id: path.parse(paths[0]).name, script: paths[0], event, index, group }];
    }) : []) : []);
}

export function selectNativeHooks(selection, nativeSources, externalSources, trust, addStamp) {
  const candidates = [...nativeSources, ...externalSources].flatMap(source =>
    namedHookCommands(source.data).map(entry => ({ ...entry, source })));
  const selected = new Set();
  const resolutions = selection.map(row => {
    const { id, mode } = row;
    const matches = candidates.filter(row => row.id.toLowerCase() === id.toLowerCase());
    checked(matches.length === 1 && matches[0].id === id, `Hook ${id} 缺少唯一、可核对的绝对脚本名称`);
    const { source, script, group, event, index } = matches[0];
    if (nativeSources.includes(source)) {
      checked(mode !== 'disabled', `原生 Hook ${id} 已注册，ACM 不禁用其保护`);
      return { ...row, status: 'native-hook-matched' };
    }
    if (mode === 'disabled') return { ...row, status: 'session-omitted' };
    checked(group.hooks.length === 1, `Hook ${id} 原生分组包含多个处理器，无法保留每个处理器的信任位置`);
    trust(script);
    addStamp(script);
    selected.add(JSON.stringify([source.file, event, index]));
    return { ...row, status: 'session-hook-selected' };
  });
  const data = {};
  if (selected.size) {
    // Keep each native matcher group's index stable across Profiles. Empty groups
    // carry no handlers. The native approval key is tied to that index.
    for (const { file, data: sourceEvents } of externalSources) {
      for (const [event, groups] of Object.entries(sourceEvents)) {
        if (event === 'state') continue;
        checked(codexHookEvents.has(event) && Array.isArray(groups), '可选原生 Hook 来源的事件表无效');
        if (!Object.hasOwn(data, event)) data[event] = [];
        for (const [index, group] of groups.entries()) {
          data[event].push(selected.has(JSON.stringify([file, event, index])) ? group : { hooks: [] });
        }
      }
    }
    for (const event of Object.keys(data)) if (!data[event].some(group => group.hooks.length)) delete data[event];
  }
  return { resolutions, data };
}
