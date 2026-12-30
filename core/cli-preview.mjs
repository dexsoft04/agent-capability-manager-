import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { contextSources, libraryOrigin, skillIndexBytes, skillOrigins } from './assembly-size.mjs';
import { capabilityDescriptions, skillModes } from './assembly.mjs';
import { engines } from './config.mjs';
import { assemblyAssets } from './plan.mjs';
import { readSkillAuthor, readSkillSummary } from './skill-summary.mjs';
import { graphemes, padText, segmentWidth, textWidth, wrapText } from './terminal-text.mjs';

const origins = [...skillOrigins, 'unknown'];
const unavailable = 'unavailable';
const noDescription = 'No description available';
const byteLabel = value => Number.isFinite(value) ? `${value} B` : unavailable;
const groupedBytes = new Intl.NumberFormat('en-US');
const estimateBytes = value => `${groupedBytes.format(value)} B`;
const label = value => value.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim();
const ownerLabels = { self: 'Self', 'third-party': 'Other', plugin: 'Plugin', official: 'Official', unknown: 'Unknown' };
const triggers = { visible: 'Auto', explicit: 'Manual', disabled: '-' };

function staticMetadata(assembly, assets, guidance, skillFiles) {
  const skills = [], estimate = {};
  for (const row of assembly.skills) {
    let origin = 'unknown';
    try {
      const asset = assets.locateSkill(row.id, () => {});
      if (asset) {
        origin = libraryOrigin(asset.kind);
        skillFiles?.set(row.id, asset.file);
        const bytes = row.mode === 'visible' ? skillIndexBytes(asset.file, row.id) : undefined;
        if (bytes !== undefined) estimate.skillIndexBytes = (estimate.skillIndexBytes ?? 0) + bytes;
      }
    } catch { /* Unverifiable assets do not contribute to an estimate. */ }
    skills.push({ ...row, origin });
  }
  for (const { bytes } of Object.values(guidance)) {
    if (bytes !== undefined) estimate.instructionBytes = (estimate.instructionBytes ?? 0) + bytes;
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

function skillRows(skills, layers, assets, nativeRows, skillFiles, preview = false) {
  const configured = capabilityDescriptions(layers, 'skills');
  const verified = new Map(nativeRows.map(row => [row.id, row]));
  function metadataFile(row) {
    const native = verified.get(row.id);
    let file = skillFiles?.get(row.id);
    if (!file && native?.status === 'native-skill-matched') file = native.nativePath;
    if (!file && !['official', 'plugin'].includes(row.origin)) {
      try { file = assets?.locateSkill(row.id, () => {})?.file; }
      catch { /* An unverified asset has no display metadata. */ }
    }
    return file;
  }
  return [...Map.groupBy(skills, row => libraryOrigin(row.origin))].flatMap(([owner, rows]) => rows.map(row => {
    const file = metadataFile(row);
    const id = row.id.split(':').at(-1);
    const description = configured.get(row.id) ?? (file && readSkillSummary(file, id)?.description) ?? noDescription;
    const author = preview && file && readSkillAuthor(file, id);
    return [preview ? author || '-' : owner, row.id, preview ? triggers[row.mode] ?? '-' : row.mode, description];
  }));
}

function groupedRows(rows, sourceOf, descriptionOf, modeOf = row => row.required ? 'required' : row.mode ?? row.status ?? 'selected') {
  return [...Map.groupBy(rows, sourceOf)].flatMap(([source, entries]) => entries.map(row =>
    [source, row.event ? `${row.id} ${row.event}` : row.id, modeOf(row), descriptionOf(row) || noDescription]));
}

export function previewTable(name, rows, columns, skills = name === 'Skill') {
  const headings = skills ? ['Author', name, 'Trigger', 'Description'] : ['Source', name, 'Mode', 'Description'];
  if (columns < 48) {
    return rows.flatMap((row, rowIndex) => [
      ...(rowIndex ? [''] : []), ...row.flatMap((value, index) => {
        const heading = headings[index].padEnd(13);
        return wrapText(value, columns - heading.length).map((line, number) =>
          `${number ? ' '.repeat(heading.length) : heading}${line}`);
      }),
    ]);
  }
  const naturalWidths = rows.reduce((widths, row) => widths.map((width, index) => Math.max(width, textWidth(row[index]))),
    headings.slice(0, -1).map(textWidth));
  const source = Math.min(naturalWidths[0], Math.max(11, Math.floor(columns / (skills ? 5 : 6))));
  const mode = Math.min(naturalWidths[2], Math.max(8, Math.floor(columns / 7)));
  const remaining = columns - source - mode - 6;
  const title = Math.min(naturalWidths[1], skills ? Math.max(Math.ceil(remaining / 2), remaining - 21) : Math.ceil(remaining / 2));
  const widths = [source, title, mode, remaining - title];
  return [headings, ...rows].flatMap(row => {
    const cells = row.map((text, index) => skills && index === 1
      ? wrapSkillId(text, widths[index]) : wrapText(text, widths[index]));
    const height = Math.max(...cells.map(lines => lines.length));
    return Array.from({ length: height }, (_, line) => cells.map((parts, index) => index === 3
      ? parts[line] ?? '' : padText(parts[line] ?? '', widths[index])).join('  ').trimEnd());
  });
}

function wrapSkillId(id, width) {
  const lines = [];
  let current = '';
  for (const part of id.match(/[^-:]+[-:]?|[-:]/gu) ?? []) {
    if (current && textWidth(current + part) > width) {
      lines.push(current);
      current = '';
    }
    const pieces = wrapText(current + part, width);
    current = pieces.pop();
    lines.push(...pieces);
  }
  return [...lines, current];
}

function bindingSource(kind, layers, row) {
  if (row.status?.startsWith('native-')) return 'native';
  if (['session-mcp-configured', 'session-hook-selected'].includes(row.status)) return 'device';
  const declaration = layers.findLast(([, layer]) => Object.values(layer[kind] ?? {})
    .some(value => Array.isArray(value) && value.includes(row.id)));
  return declaration ? (declaration[0] ?? 'common') : 'unknown';
}

function resolveGuidance(assembly, assets, device) {
  const rows = {};
  for (const kind of ['rules', 'instructions']) {
    const file = assembly?.[kind]?.file;
    if (!file) continue;
    const root = device?.roots?.[kind];
    if (typeof root !== 'string' || !path.isAbsolute(root)) {
      rows[kind] = { file, problem: 'No device source' };
      continue;
    }
    try {
      const { canonical, body } = assets.readReference(kind, file);
      rows[kind] = { file: canonical, bytes: Buffer.byteLength(body) };
    } catch (error) {
      const missing = ['ENOENT', 'ENOTDIR'].includes(error.code);
      rows[kind] = { file: path.join(root, file), problem: missing ? 'Source missing' : 'Source unverified' };
    }
  }
  return rows;
}

const guidanceStatuses = {
  'native-file-matched': 'Native path matched',
  'native-candidate': 'Native path matched',
  'native-instructions-matched': 'Native configuration matched',
  'session-instructions': 'Session delivery planned',
  'session-append': 'Session delivery planned',
  skipped: 'Engine check failed',
  blocked: 'Engine check failed',
  unverified: 'Engine check failed',
};

function guidanceRows(selection, observed, entries, scope, attempted) {
  const files = new Map();
  for (const entry of entries) {
    let file = entry.file, problem;
    try { file = fs.realpathSync(file); }
    catch { problem = 'Native entry could not be resolved'; }
    const row = files.get(file) ?? { file, source: 'Native', scope: entry.scope.toLowerCase(),
      status: problem ?? 'Native source found', problem, entries: [] };
    row.entries.push(entry);
    files.set(file, row);
  }
  const rows = [...files.values()];
  if (selection) {
    const matched = files.get(selection.file);
    const row = { ...matched, file: selection.file, entries: matched?.entries ?? [],
      source: 'ACM', scope, problem: selection.problem };
    row.status = row.problem ?? guidanceStatuses[observed?.status] ??
      (attempted ? 'Engine check unavailable' : 'Engine not probed');
    if (row.status === 'Engine check failed' && row.entries.length) row.status += ' / Native source found';
    if (matched) rows[rows.indexOf(matched)] = row;
    else rows.push(row);
  }
  return rows;
}

function pathLines(file, width) {
  const lines = [];
  let part = '', used = 0;
  for (const { segment } of graphemes.segment(file)) {
    const size = segmentWidth(segment);
    if (used + size > width) {
      lines.push(part);
      part = '';
      used = 0;
    }
    part += segment;
    used += size;
  }
  return [...lines, part];
}

function guidanceDetails(type, rows, columns, safe) {
  const lines = [type];
  if (!rows.length) lines.push('  None selected');
  const appendPath = (file, indent) => {
    lines.push(...pathLines(safe(file), columns - indent.length).map(line => indent + line));
  };
  for (const { file, source, scope, status, entries } of rows) {
    const sourceScope = source === 'Native' ? entries[0].scope : scope;
    lines.push(...previewFields([[`${source} / ${sourceScope}`, status]], columns - 2, safe).map(line => '  ' + line));
    appendPath(file, '    ');
    for (const entry of entries) {
      if (entry.file === file) lines.push(`    ${entry.scope} entry (path above)`);
      else {
        lines.push(`    ${entry.scope} entry`);
        appendPath(entry.file, '      ');
      }
    }
    if (entries.length > 1) lines.push(`    Native entries  ${entries.length}`);
  }
  return lines;
}

function shortHomePath(file) {
  const home = os.homedir();
  if (!home || !path.isAbsolute(file)) return file;
  const relative = path.relative(home, file);
  if (path.isAbsolute(relative) || relative.split(path.sep)[0] === '..') return file;
  return relative ? `~${path.sep}${relative}` : '~';
}

function guidanceTable(rows, columns, safe, displayPath) {
  const headings = ['Type', 'Source', 'Scope', 'Path'];
  const cells = rows.map(({ type, source, scope, file }) => [type, source, safe(scope), displayPath(file)]);
  if (columns < 48) {
    return [...wrapText(headings.join('  '), columns), ...cells.flatMap(([type, source, scope, file]) => [
      ...wrapText([type, source, scope].join('  '), columns),
      ...pathLines(file, columns - 2).map(line => '  ' + line),
    ])];
  }
  const widths = [
    Math.max(...cells.map(([type]) => textWidth(type)), textWidth(headings[0])),
    textWidth(headings[1]),
    Math.min(Math.max(...cells.map(row => textWidth(row[2])), textWidth(headings[2])), Math.floor(columns / 4)),
  ];
  const prefix = cells => cells.map((value, i) => padText(value, widths[i])).join('  ') + '  ';
  const blank = prefix(['', '', '']);
  return [prefix(headings.slice(0, 3)) + headings[3], ...cells.flatMap(([type, source, scope, file]) => {
    const scopes = wrapText(scope, widths[2]);
    const paths = pathLines(file, columns - blank.length);
    return Array.from({ length: Math.max(scopes.length, paths.length) }, (_, i) => {
      const start = i && !scopes[i] ? blank : prefix([i ? '' : type, i ? '' : source, scopes[i] ?? '']);
      return paths[i] === undefined ? start.trimEnd() : start + paths[i];
    });
  })];
}

function previewFields(fields, columns, safe, minimumWidth = 0) {
  const width = Math.max(minimumWidth, Math.max(...fields.map(([name]) => name.length)) + 2);
  if (columns - width < 20) {
    return fields.flatMap(([name, value]) => [
      ...wrapText(safe(name), columns), ...wrapText(safe(value), columns - 2).map(line => '  ' + line),
    ]);
  }
  const indent = ' '.repeat(width);
  return fields.flatMap(([name, value]) => wrapText(safe(value), columns - width)
    .map((part, index) => `${index ? indent : name.padEnd(width)}${part}`));
}

export function previewContext(estimate, { nativeInspection, columns, safe }) {
  const parts = estimate[contextSources] ?? {};
  const total = estimate.contextBytes;
  const undiscovered = nativeInspection ? 'Not counted' : 'Not probed';
  const source = value => value === undefined ? undiscovered : value === 0 ? '0 B counted' : estimateBytes(value);
  const managed = parts.managed ?? (nativeInspection ? undefined : total);
  const lines = ['Context (estimate)', ...previewFields([
    ['ACM Managed', managed === undefined ? 'Not estimated' : estimateBytes(managed)],
    ['Native Skills', source(parts.official)],
    ['Plugin Skills', source(parts.plugin)],
    ['Total', total === undefined ? 'Not estimated' : estimateBytes(total)],
  ], columns, safe, 16)];
  const scope = estimate.mcpSchemaBytes === undefined
    ? 'Excludes uncounted native sources and MCP schemas.' : 'Excludes uncounted native sources.';
  const notes = ['Skill index counts name, newline and description. First model requests may differ.', scope];
  lines.push(...notes.flatMap(note => wrapText(note, columns - 2).map(line => `  ${line}`)));
  return lines;
}

export function printPreview(report, { flags, layers, assembly, device, description, action = 'preview', skillFiles, nativeGuidance = [], redact }) {
  const native = report.native?.selection;
  const assets = device && assemblyAssets(device);
  const guidance = action === 'preview' || !report.engine && !report.context?.engine
    ? resolveGuidance(assembly, assets, device) : {};
  const metadata = !report.engine && !report.context?.engine && assembly && assets
    ? staticMetadata(assembly, assets, guidance, skillFiles) : undefined;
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
    const engine = report.context?.engine ?? (typeof report.engine === 'string' ? report.engine : undefined);
    const nativeInspection = engines.includes(engine) && !report.simulation && report.mode !== 'native-launch';
    const engineLabel = engine ? nativeInspection ? engine : `${engine} (not probed)` : 'Unspecified';
    const modes = { Auto: 'visible', Manual: 'explicit', Disabled: 'disabled' };
    const skillCount = mode => skills.filter(row => row.mode === mode).length;
    const selectionSource = { cli: 'CLI', dotenv: 'Project .env', process: 'Process ACM_ENVS' };
    const source = selectionSource[report.selection?.envs[0]?.source];
    const fields = [
      ['Env', names.join(', ') || 'common'],
      ...(description ? [['Description', description]] : []),
      ...(source ? [['Selection', source]] : []),
      ...(layers.length > 1 ? [['Layers', layers.map(([name]) => name ?? 'common').join(' → ')]] : []),
      ['Engine', engineLabel],
    ];
    const lines = previewFields(fields, columns, safe, 16);
    const displayPath = file => label(flags.verbose ? redact(file) : shortHomePath(redact(file)));
    const paths = [];
    const guidanceIssues = [];
    for (const [kind, type] of [['rules', 'Rules'], ['instructions', 'Instructions']]) {
      const layer = layers.findLast(([, item]) => item[kind]?.file);
      const rows = guidanceRows(guidance[kind], native?.[kind] ?? report[kind],
        nativeGuidance.filter(row => row.kind === kind), layer?.[0] ?? 'common', nativeInspection);
      if (flags.verbose) lines.push('', ...guidanceDetails(type, rows, columns, safe));
      for (const row of rows) {
        if (row.problem) guidanceIssues.push(`${type} (${row.source} ${row.scope})  ${row.problem}  ${displayPath(row.file)}`);
        else paths.push({ type, ...row });
      }
    }
    if (!flags.verbose && paths.length) lines.push('', ...guidanceTable(paths, columns, safe, displayPath));
    const previewIssues = [...issues.map(safe), ...guidanceIssues];
    lines.push('', ...previewFields([
      ['Skills', Object.entries(modes).map(([name, mode]) => `${name} ${skillCount(mode)}`).join('  ')],
      ['Owners', origins.map(origin => `${ownerLabels[origin]} ${skills.filter(row => libraryOrigin(row.origin) === origin).length}`).join('  ')],
      ['MCP', `Selected ${mcpNames.length}`],
      ['Hooks', `Selected ${hookCount - managed.length}  Managed ${managed.length}`],
      ['Native Hooks', required ? 'Required' : 'Optional'],
      ['Registrations', Array.isArray(native?.hooks?.bindings) ? `Verified ${registrations.length}` : 'Not probed'],
      ...[['Codex account', report.codexHookAccount], ['Claude account', report.claudeHookAccount]].filter(([, account]) => account),
    ], columns, safe, 16));
    lines.push('', ...previewContext(estimate, { nativeInspection, columns, safe }));
    if (flags.verbose) lines.push(...previewFields([
      ['Skill index', byteLabel(estimate.skillIndexBytes)],
      ['Guidance', byteLabel(estimate.instructionBytes)],
      ['MCP schema', byteLabel(estimate.mcpSchemaBytes)],
    ], columns, safe, 16));
    lines.push('', ...previewFields([['Issues', previewIssues.length ? String(previewIssues.length) : 'None']], columns, safe, 16));
    for (const issue of previewIssues) lines.push(...wrapText(issue, columns - 2).map(part => `  ${part}`));
    const addTable = (name, rows) => {
      if (rows.length) lines.push('', ...previewTable(name, rows.map(row => row.map(safe)), columns));
    };
    addTable('Skill', skillRows(skills, layers, assets, native?.skills ?? [], skillFiles, true));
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
  if (action === 'doctor' && report.nativeSources?.length) {
    lines.push('Overlapping sources');
    for (const { kind, id, sources } of report.nativeSources) {
      lines.push(`  ${label(kind)} ${label(id)}`);
      lines.push(...sources.map(({ scope, file }) => `    ${label(scope)} ${label(file)}`));
    }
  }
  if (flags.skills && skills.length) lines.push('', ...previewTable('Skill', skillRows(skills, layers, assets, native?.skills ?? [], skillFiles), 120, false));
  if (flags.mcp) lines.push('MCP list', ...expand(mcp, row => bindingSource('mcp', layers, row)));
  if (flags.hooks) lines.push('Hook list', ...expand([...hooks, ...registrations], row => bindingSource('hooks', layers, row)));
  if (managed.length) lines.push('', ...previewTable('Hook', managed, 120));
  console.log(lines.map(line => redact(line)).join('\n'));
}
