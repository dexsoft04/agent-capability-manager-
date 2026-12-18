import fs from 'node:fs';
import path from 'node:path';
import { requireThat } from './config.mjs';
import { codexBundled } from './adapters.mjs';

function claudeFlags(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
  const header = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text)?.[1];
  requireThat(header !== undefined, '无法核对技能 SKILL.md frontmatter');
  const flags = {};
  for (const key of ['disable-model-invocation', 'user-invocable']) {
    const rows = header.match(new RegExp(`^(?:${key}|["']${key}["'])[ \\t]*:.*$`, 'gm')) ?? [];
    const value = rows[0]?.match(/:\s*(true|false)[ \t]*(?:#.*)?$/)?.[1];
    requireThat(rows.length < 2 && (!rows.length || value), `SKILL.md ${key} 必须是唯一布尔字段`);
    flags[key] = value ? value === 'true' : null;
  }
  return flags;
}

export function inspectSkillRows(rows, { facts, rules, addStamp, contract, implicit, real }) {
  const observed = [], delta = [];
  for (const entry of rows) {
    const owned = facts.filter((skill) => skill.scope === 'personal' && skill.canonical === entry.canonical);
    requireThat(owned.length === 1 && !codexBundled.includes(owned[0].name) && !facts.some((skill) =>
      skill.scope === 'project' && skill.name.toLowerCase() === owned[0].name.toLowerCase()), 'skills.config 必须匹配唯一的已安装个人来源，不改官方、插件或项目技能');
    const f = owned[0];
    requireThat((f.file === entry.path || f.canonical === entry.path) && !facts.some((other) => other !== f && other.scope === 'personal' && other.name === f.name),
      'skills.config 路径或技能名称有歧义');
    const native = rules.filter((rule) => rule.path === f.file || rule.path === f.canonical || real(rule.path) === f.canonical);
    const sidecar = implicit(f), frontmatter = claudeFlags(f.file);
    addStamp(f.file);
    addStamp(path.join(path.dirname(f.file), 'agents/openai.yaml'));
    const claudeDisabled = frontmatter['disable-model-invocation'];
    const conflict = (claudeDisabled === true && sidecar !== false) || (claudeDisabled === false && sidecar === false);
    if (entry.enabled) {
      requireThat(!native.some((rule) => !rule.enabled), `技能 ${f.name} 已被原生禁用；enabled=true 不会重新启用`);
      requireThat(!conflict, `技能 ${f.name} 的 SKILL.md disable-model-invocation 与 agents/openai.yaml policy.allow_implicit_invocation 不一致或 Codex 限制缺失；请先审核原件`);
    } else if (!native.some((rule) => rule.path === f.file && !rule.enabled)) {
      requireThat(!contract, `技能 ${f.name} 的 enabled=false 会改变既有等价基线；此合同不裁剪技能`);
      requireThat(!native.some((rule) => rule.enabled), `技能 ${f.name} 有原生启用规则，不能覆盖`);
      delta.push(f.file);
    }
    observed.push({ id: f.name, enabled: entry.enabled, origin: entry.origin, action: entry.enabled ? 'inherited' : delta.includes(f.file) ? 'session-disabled' : 'native-disabled',
      codex: { allowImplicitInvocation: sidecar }, claudeCode: frontmatter, ...(conflict ? { metadataConflict: true } : {}) });
  }
  return { observed, delta };
}
