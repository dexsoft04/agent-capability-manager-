import path from 'node:path';
import { libraryOrigin, skillIndexBytes, skillOrigins } from './assembly-size.mjs';
import { capabilityDescriptions, skillModes } from './assembly.mjs';
import { assemblyAssets } from './plan.mjs';
import { readSkillSummary } from './skill-summary.mjs';
import { padText, textWidth, wrapText } from './terminal-text.mjs';

const origins = [...skillOrigins, 'unknown'];
const unavailable = 'unavailable';
const noDescription = 'No description available';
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

function expand(rows, source) {
  return [...Map.groupBy(rows, source)].flatMap(([name, entries]) => [
    `  ${name}`,
    ...entries.map(row => `    ${row.id} (${row.required ? 'required' : label(row.mode ?? 'selected')})`),
  ]);
}

function skillRows(skills, layers, device, nativeRows, skillFiles) {
  const configured = capabilityDescriptions(layers, 'skills');
  const verified = new Map(nativeRows.map(row => [row.id, row]));
  const assets = device && assemblyAssets(device);
  function purpose(row) {
    if (configured.has(row.id)) return configured.get(row.id);
    const native = verified.get(row.id);
    let file = skillFiles?.get(row.id);
    if (!file && native?.status === 'native-skill-matched') file = native.nativePath;
    if (!file && !['official', 'plugin'].includes(row.origin)) {
      try { file = assets?.locateSkill(row.id, () => {})?.file; }
      catch { /* An unverified asset has no display metadata. */ }
    }
    return (file && readSkillSummary(file, row.id.split(':').at(-1))?.description) || noDescription;
  }
  return groupedRows(skills, row => libraryOrigin(row.origin), purpose);
}

function groupedRows(rows, sourceOf, descriptionOf, modeOf = row => row.required ? 'required' : row.mode ?? row.status ?? 'selected') {
  return [...Map.groupBy(rows, sourceOf)].flatMap(([source, entries]) => entries.map(row =>
    [source, row.event ? `${row.id} ${row.event}` : row.id, modeOf(row), descriptionOf(row) || noDescription]));
}

export function previewTable(name, rows, columns) {
  const headings = ['Source', name, 'Mode', 'Description'];
  if (columns < 48) {
    return [...wrapText(headings.join('  '), columns), ...rows.flatMap(([source, id, mode, description]) => [
      '', ...wrapText([source, id, mode].join('  '), columns), ...wrapText(description, columns - 2).map(line => `  ${line}`),
    ])];
  }
  const naturalWidths = rows.reduce((widths, row) => widths.map((width, index) => Math.max(width, textWidth(row[index]))),
    headings.slice(0, -1).map(textWidth));
  const source = Math.min(naturalWidths[0], Math.max(11, Math.floor(columns / 6)));
  const mode = Math.min(naturalWidths[2], Math.max(8, Math.floor(columns / 7)));
  const remaining = columns - source - mode - 6;
  const title = Math.min(naturalWidths[1], Math.floor(remaining / 2));
  const widths = [source, title, mode, remaining - title];
  return [headings, ...rows].flatMap(row => {
    const cells = row.map((text, index) => wrapText(text, widths[index]));
    const height = Math.max(...cells.map(lines => lines.length));
    return Array.from({ length: height }, (_, line) => cells.map((parts, index) => index === 3
      ? parts[line] ?? '' : padText(parts[line] ?? '', widths[index])).join('  ').trimEnd());
  });
}

function bindingSource(kind, layers, row) {
  if (row.status?.startsWith('native-')) return 'native';
  if (['session-mcp-configured', 'session-hook-selected'].includes(row.status)) return 'device';
  const declaration = layers.findLast(([, layer]) => Object.values(layer[kind] ?? {})
    .some(value => Array.isArray(value) && value.includes(row.id)));
  return declaration ? (declaration[0] ?? 'common') : 'unknown';
}

function guidanceField(kind, assembly, native, report, layers) {
  const declared = assembly?.[kind];
  const observed = native?.[kind] ?? report[kind];
  const name = declared?.file ?? observed?.file;
  if (!name) return 'none';
  const layer = layers.findLast(([, item]) => item[kind]?.file === name);
  const source = layer ? layer[0] ?? 'common' : 'native';
  return [name, `source ${source}`, observed?.status ?? 'configured, native not checked', observed?.description].filter(Boolean).join(', ');
}

function previewFields(fields, columns, safe) {
  const width = Math.max(...fields.map(([name]) => name.length)) + 2;
  const indent = ' '.repeat(width);
  return fields.flatMap(([name, value]) => wrapText(safe(value), columns - width)
    .map((part, index) => `${index ? indent : name.padEnd(width)}${part}`));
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
  const managed = report.managedHooks ? report.managedHooks.rows.map(row => [
    `ACM ${report.managedHooks.engine}`, row.id, report.managedHooks.status,
    row.slots?.map(slot => `${slot.event} ${slot.group}${slot.matcher === undefined ? '' : ` / ${slot.matcher}`} (${slot.handlers})`).join(', ') ||
      row.events?.join(', ') || noDescription,
  ]) : Object.entries(assembly?.hooks?.managed ?? {}).filter(([engine]) =>
    !report.context?.engine && typeof report.engine !== 'string' || report.context?.engine === engine || report.engine === engine)
    .flatMap(([engine, entries]) => entries.map(id => [`ACM ${engine}`, id, 'unchecked', noDescription]));
  const mcpNames = mcp.filter(row => row.mode !== 'disabled').map(row => row.id);
  const hookCount = hooks.filter(row => row.mode !== 'disabled').length + managed.length;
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
  if (action === 'preview') {
    const columns = Math.max(20, process.stdout.columns || 120);
    const safe = value => label(redact(value));
    const hookRegistration = Array.isArray(native?.hooks?.bindings)
      ? `${registrations.length} native registration${registrations.length === 1 ? '' : 's'} verified` : 'native registrations not checked';
    const fields = [
      ['Env', `${names.join(', ') || 'common'}${description ? `, ${description}` : ''}`],
      ['Rules', guidanceField('rules', assembly, native, report, layers)],
      ['Instructions', guidanceField('instructions', assembly, native, report, layers)],
      ['Skills', `${skillModeCounts.replaceAll(' · ', ', ')} (${skillOriginCounts.replaceAll(' · ', ', ')})`],
      ['MCP', String(mcpNames.length)],
      ['Hooks', `${hookCount} selected, ${required ? 'native required' : 'native not required by ACM'}, ${hookRegistration}${report.codexHookAccount ? `, Codex account ${report.codexHookAccount}` : ''}${report.claudeHookAccount ? `, Claude account ${report.claudeHookAccount}` : ''}`],
      ['Context', `${typeof estimate.contextBytes === 'number' ? '~' : ''}${byteLabel(estimate.contextBytes)} (Skill index ${byteLabel(estimate.skillIndexBytes)}, instructions ${byteLabel(estimate.instructionBytes)}, MCP schema ${byteLabel(estimate.mcpSchemaBytes)})`],
      ['Issues', issues.length ? String(issues.length) : 'none'],
    ];
    const lines = previewFields(fields, columns, safe);
    const limit = 16;
    for (const issue of issues.slice(0, limit)) lines.push(...wrapText(safe(issue), columns - 2).map(part => `  ${part}`));
    if (issues.length > limit) lines.push(`  ${issues.length - limit} more. Run acm preview --json.`);
    const addTable = (name, rows) => {
      if (rows.length) lines.push('', ...previewTable(name, rows.map(row => row.map(safe)), columns));
    };
    addTable('Skill', skillRows(skills, layers, device, native?.skills ?? [], skillFiles));
    const mcpDescriptions = capabilityDescriptions(layers, 'mcp');
    addTable('MCP', groupedRows(mcp, row => bindingSource('mcp', layers, row), row =>
      mcpDescriptions.get(row.id.toLowerCase()) ?? row.description));
    addTable('Hook', groupedRows(hooks, row => bindingSource('hooks', layers, row), row => row.description).concat(
      managed, registrations.map(row => ['native', row.id, 'registered', noDescription])));
    console.log(lines.join('\n'));
    return;
  }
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
  if (flags.skills && skills.length) lines.push('', ...previewTable('Skill', skillRows(skills, layers, device, native?.skills ?? [], skillFiles), 120));
  if (flags.mcp) lines.push('MCP list', ...expand(mcp, row => bindingSource('mcp', layers, row)));
  if (flags.hooks) lines.push('Hook list', ...expand([...hooks, ...registrations], row => bindingSource('hooks', layers, row)));
  if (managed.length) lines.push('', ...previewTable('Hook', managed, 120));
  console.log(lines.map(line => redact(line)).join('\n'));
}
