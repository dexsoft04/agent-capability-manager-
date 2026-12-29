import path from 'node:path';
import { libraryOrigin, skillIndexBytes, skillOrigins } from './assembly-size.mjs';
import { skillDescriptions, skillModes } from './assembly.mjs';
import { assemblyAssets } from './plan.mjs';
import { readSkillSummary, skillPurpose } from './skill-summary.mjs';

const origins = [...skillOrigins, 'unknown'];
const unavailable = '不可得';
const byteLabel = value => Number.isFinite(value) ? `${value} B` : unavailable;
const label = value => value.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim();

function staticMetadata(assembly, device) {
  const assets = assemblyAssets(device);
  const skills = [], estimate = {};
  for (const row of assembly.skills) {
    let origin = 'unknown';
    try {
      const asset = assets.locateSkill(row.id, () => {});
      if (asset) {
        origin = libraryOrigin(asset.kind);
        const bytes = row.mode === 'visible' ? skillIndexBytes(asset.file, row.id) : undefined;
        if (bytes !== undefined) estimate.skillIndexBytes = (estimate.skillIndexBytes ?? 0) + bytes;
      }
    } catch { /* Unverifiable assets do not contribute to an estimate. */ }
    skills.push({ ...row, origin });
  }
  for (const kind of ['rules', 'instructions']) {
    if (!assembly[kind]) continue;
    try {
      const { body } = assets.readReference(kind, assembly[kind].file);
      estimate.instructionBytes = (estimate.instructionBytes ?? 0) + Buffer.byteLength(body);
    } catch { /* The document size is unavailable. */ }
  }
  if (Object.keys(estimate).length) estimate.contextBytes = Object.values(estimate).reduce((sum, bytes) => sum + bytes, 0);
  return { skills, estimate };
}

function expand(rows, source, purpose) {
  return [...Map.groupBy(rows, source)].flatMap(([name, entries]) => [
    `  ${name}`,
    ...entries.map(row => `    ${row.id} (${row.required ? 'required' : label(row.mode ?? 'selected')})${purpose ? ` · ${purpose(row)}` : ''}`),
  ]);
}

function skillList(skills, layers, device, nativeRows, skillFiles) {
  const configured = skillDescriptions(layers);
  const verified = new Map(nativeRows.map(row => [row.id, row]));
  const assets = device && assemblyAssets(device);
  return expand(skills, row => libraryOrigin(row.origin), row => {
    if (configured.has(row.id)) return configured.get(row.id);
    const native = verified.get(row.id);
    let file = skillFiles?.get(row.id);
    if (!file && native?.status === 'native-skill-matched') file = native.nativePath;
    if (!file && !['official', 'plugin'].includes(row.origin)) {
      try { file = assets?.locateSkill(row.id, () => {})?.file; }
      catch { /* An unverified asset has no display metadata. */ }
    }
    const description = file && readSkillSummary(file, row.id.split(':').at(-1))?.description;
    return skillPurpose(description);
  });
}

function bindingSource(kind, layers, row) {
  if (row.status?.startsWith('native-')) return 'native';
  if (['session-mcp-configured', 'session-hook-selected'].includes(row.status)) return 'device';
  const declaration = layers.findLast(([, layer]) => Object.values(layer[kind] ?? {})
    .some(value => Array.isArray(value) && value.includes(row.id)));
  return declaration ? (declaration[0] ?? 'common') : 'unknown';
}

export function printPreview(report, { flags, layers, assembly, device, description, action = 'preview', skillFiles, redact }) {
  const native = report.native?.selection;
  const metadata = !report.engine && !report.context?.engine && assembly && device ? staticMetadata(assembly, device) : undefined;
  const skills = report.assembly?.skills && native ? report.assembly.skills :
    report.skills ?? metadata?.skills ?? report.assembly?.skills ??
    (report.items ?? []).map(row => ({ ...row, mode: row.mode === 'universal' ? 'visible' : row.mode, origin: 'unknown' }));
  const mcp = native?.mcp ?? report.mcp ?? assembly?.mcp ?? report.tools ?? [];
  const registrations = (native?.hooks?.bindings ?? []).filter(row => !row.source.includes('<session-flags>'))
    .map(row => ({ id: `${row.event} ${row.group + 1}.${row.index + 1}`, status: 'native-trust-matched' }));
  const hooks = native?.hooks?.selection ?? (report.engine ? report.hooks : assembly?.hooks?.selection) ?? report.hooks ?? [];
  const mcpNames = mcp.filter(row => row.mode !== 'disabled').map(row => row.id);
  const hookCount = hooks.filter(row => row.mode !== 'disabled').length;
  const required = report.nativeHooksRequired ?? assembly?.hooks?.require_native;
  const estimate = report.assemblySize ?? metadata?.estimate ?? {};
  const names = report.selection?.envs.map(({ name }) => name) ?? [report.env ?? report.context?.acmProfile].filter(Boolean);
  const fileNames = kind => {
    const rows = assembly?.[kind] ?? native?.[kind] ?? report[kind];
    return (Array.isArray(rows) ? rows : [rows]).map(row => row?.file ?? row?.id).filter(Boolean)
      .map(file => path.basename(file)).join(', ') || 'none';
  };
  const skillModeCounts = skillModes.map(mode => `${mode} ${skills.filter(row => row.mode === mode).length}`).join(' · ');
  const skillOriginCounts = origins.map(origin =>
    `${origin} ${skills.filter(row => libraryOrigin(row.origin) === origin).length}`).join(' · ');
  const issues = [...new Set([...(report.issues ?? []), ...(report.native?.warnings ?? [])].filter(Boolean))];
  const lines = [
    `Env ${names.join(', ') || 'common'}${description ? ` · ${description}` : ''}`,
    `Rules ${fileNames('rules')}`,
    `Instructions ${fileNames('instructions')}`,
    `Skills ${skillModeCounts} (${skillOriginCounts})`,
    `MCP ${mcpNames.length}${mcpNames.length ? ` · ${mcpNames.slice(0, 5).join(', ')}` : ''}${mcpNames.length > 5 ? ` (+${mcpNames.length - 5})` : ''}`,
    `Hooks ${hookCount} selected${required ? ' · native required' : ''}${registrations.length ? ` · ${registrations.length} native registrations` : ''}`,
    `Context ${typeof estimate.contextBytes === 'number' ? '~' : ''}${byteLabel(estimate.contextBytes)} (Skill index ${byteLabel(estimate.skillIndexBytes)} · instructions ${byteLabel(estimate.instructionBytes)} · MCP schema ${byteLabel(estimate.mcpSchemaBytes)})`,
  ];
  if (action === 'doctor') {
    const installed = report.installed ?? report.engine;
    const engine = report.context?.engine ?? report.engine;
    const status = !installed?.version || report.issues?.length ? 'issues reported' :
      installed.compatible === false ? 'version outside verified range' : 'ready';
    const hookCount = native?.hooks?.bindings ? registrations.length : 'unverified';
    lines.push(`Native ${engine} · ${status} · version ${installed?.version ?? unavailable} · Hook registrations ${hookCount}`);
  }
  lines.push(issues.length ? 'Issues' : 'Issues none');
  if (issues.length) {
    const limit = 25 - lines.length;
    const shown = issues.length > limit ? issues.slice(0, limit - 1) : issues;
    lines.push(...shown.map(issue => `  ${label(issue)}`));
    if (shown.length < issues.length) lines.push(`  ${issues.length - shown.length} more. Run ${action} with --json.`);
  }
  if (flags.skills && skills.length) lines.push('Skill list', ...skillList(skills, layers, device, native?.skills ?? [], skillFiles));
  if (flags.mcp) lines.push('MCP list', ...expand(mcp, row => bindingSource('mcp', layers, row)));
  if (flags.hooks) lines.push('Hook list', ...expand([...hooks, ...registrations], row => bindingSource('hooks', layers, row)));
  console.log(lines.map(line => redact(line)).join('\n'));
}
