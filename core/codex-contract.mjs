import fs from 'node:fs';
import path from 'node:path';
import { AcmError, own, readConfig } from './config.mjs';

function isFile(file, follow = true) {
  try { return (follow ? fs.statSync(file) : fs.lstatSync(file)).isFile(); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
function requireEvidence(ok, message) {
  if (!ok) throw new AcmError('CODEX_CONTRACT', message);
}
const hookNames = (command) => typeof command === 'string' ?
  [...new Set([...command.matchAll(/(?<![\w.-])([a-z][a-z0-9_]*\.py)(?=$|[\s'";])/g)].map((match) => match[1]))] : [];

export function inspectCodexContract(contract, { facts, rules, sourceOf, root, addStamp, base, overlay, explicit }) {
  const issues = [], verified = { visible: [], explicit: [], disabled: [] }, sameOriginProjectAliases = [];
  const native = facts.filter((f) => f.scope === 'personal');
  const expected = new Map();
  for (const mode of Object.keys(verified)) for (const id of contract[mode]) expected.set(id, mode);
  const selected = new Set(contract.selected);
  for (const [id, mode] of expected) {
    try {
      const matches = native.filter((f) => f.name.toLowerCase() === id);
      requireEvidence(matches.length === 1 && matches[0].name === id, '个人来源缺失或不唯一');
      const f = matches[0];
      const aliases = facts.filter((candidate) => candidate.scope === 'project' && candidate.name.toLowerCase() === id);
      for (const alias of aliases) {
        // Codex 0.178 deduplicates this explicit-only case by source. Require the
        // same whole directory so a project-side sidecar cannot alter invocation.
        requireEvidence(mode === 'explicit' && alias.name === id && alias.canonical === f.canonical &&
          fs.realpathSync(path.dirname(alias.file)) === fs.realpathSync(path.dirname(f.file)) &&
          !rules.some((row) => row.path === alias.file), '个人/项目同名，无法证明是同一显式技能的等价目录链接');
        addStamp(alias.file);
        addStamp(path.join(path.dirname(alias.file), 'agents/openai.yaml'));
      }
      requireEvidence(!selected.has(id) || f.canonical === sourceOf(id), '旧选择集与可信原件路径不一致');
      addStamp(f.file);
      const rows = rules.filter((entry) => entry.path === f.file || entry.path === f.canonical);
      requireEvidence(!rows.some((row) => row.enabled) || !rows.some((row) => !row.enabled), '同一技能的原生路径规则互相冲突');
      requireEvidence(!rows.some((row) => !row.enabled) || rows.some((row) => row.path === f.file && !row.enabled), '原生禁用未覆盖发现路径');
      const actual = rows.some((row) => !row.enabled) ? 'disabled' : explicit(f) ? 'explicit' : 'visible';
      addStamp(path.join(path.dirname(f.file), 'agents/openai.yaml'));
      requireEvidence(actual === mode, `实际状态 ${actual} 与基线 ${mode} 不符（不会启用或裁剪）`);
      verified[mode].push(id);
      if (aliases.length) sameOriginProjectAliases.push(id);
    } catch (error) {
      issues.push(`技能 ${id}：${error instanceof AcmError ? error.message : '来源或元数据不可核对'}`);
    }
  }
  const extras = [...new Set(native.map((f) => f.name).filter((name) => !expected.has(name)))].sort();
  if (extras.length) issues.push('发现未列入既有用户目录基线的技能；保留原样，先复核目录差异');
  const skillIssues = [...issues];

  const hooksFile = path.join(root, 'hooks.json');
  let hookRows = {};
  if (contract.nativeHooks.length) {
    addStamp(hooksFile);
    if (isFile(hooksFile, false)) {
      try { hookRows = readConfig(hooksFile, 'Codex hooks.json')?.hooks ?? {}; } catch { /* Report absent evidence below. */ }
    }
  }
  const hooks = contract.nativeHooks.map(({ event, path: relative, count }) => {
    const file = path.join(root, relative), name = path.basename(relative);
    addStamp(file);
    const groups = own(hookRows, event) && Array.isArray(hookRows[event]) ? hookRows[event] : [];
    const json = groups.flatMap((group) => Array.isArray(group?.hooks) ? group.hooks : []).filter((row) => row?.type === 'command')
      .filter((row) => hookNames(row.command).includes(name)).length;
    const inline = [base.hookRefs, overlay.hookRefs].flatMap((refs) => refs?.[event] ?? []).filter((names) => names.includes(name)).length;
    const present = isFile(file);
    return { event, path: relative, expected: count, json, inline, status: !present ? 'file-not-found' :
      json + inline === count && !(json && inline) ? 'named-references-match' : 'references-not-proven' };
  });
  const artifacts = (relativePaths = []) => relativePaths.map((relative) => {
    const file = path.join(root, relative);
    addStamp(file);
    return { path: relative, status: isFile(file) ? 'file-present-not-executed' : 'file-not-found' };
  });
  const workspaceGuide = artifacts(['AGENTS.md'])[0];
  const workflows = artifacts(contract.workflows), agents = artifacts(contract.agents);
  const mcp = (contract.mcp ?? []).map((name) => {
    const state = own(overlay.mcp, name) ? overlay.mcp[name] : own(base.mcp, name) ? base.mcp[name] : undefined;
    return { name, status: state === true ? 'configured-not-connected' : state === false ? 'disabled' : 'not-configured' };
  });
  if (workspaceGuide.status === 'file-not-found') issues.push('旧入口的原生用户 AGENTS 未找到');
  if (hooks.length) issues.push('必需原生 Hooks 仅核对静态登记；尚未验收工作区信任、触发、阻断与恢复，不启动替代入口');
  if (workflows.length || agents.length) issues.push('Workflow/参与者仅核对静态入口；尚未验收旧任务流程、权限及恢复');
  if (mcp.length) issues.push('必需 MCP 仅核对静态登记；未获准验证服务、工具权限和有效 schema，不以缺少工具的会话替代');
  return { id: contract.id, skillsStatus: skillIssues.length ? 'drift' : 'matched-static', verified, extras, sameOriginProjectAliases, skillIssues, issues, workspaceGuide,
    hooks, hooksFeature: overlay.hooksEnabled ?? base.hooksEnabled ?? null, workflows, agents, mcp, gate: issues.length ? 'blocked' : 'matched-static' };
}
