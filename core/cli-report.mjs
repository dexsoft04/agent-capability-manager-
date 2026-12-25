import { codexProjectionIssue } from './run.mjs';
import { skillOrigins } from './assembly-size.mjs';

const identity = value => value;

export function outputJson(data, redact = identity) {
  const context = data.context;
  // Keep the plan digest and persisted contexts independent of CLI field aliases.
  const result = context?.acmProfile ? { ...data, context: { ...context, env: context.acmProfile } } : data;
  console.log(JSON.stringify(result, (key, value) => key === 'dotenvPath' ? value : redact(value), 2));
}
export function engineView(view, engine, variableView) {
  const issue = engine === 'codex' && codexProjectionIssue(view.assembly, view.native?.selection);
  const advisory = view.native?.assemblyMode === 'best-effort';
  const selection = view.native?.selection;
  const reported = selection?.skills ?? [];
  const assembly = view.assembly && { ...view.assembly, skills: [
    ...view.assembly.skills.map(row => ({ ...row, origin: reported.find(item => item.id === row.id)?.origin ?? 'unknown' })),
    ...reported.filter(row => ['plugin', 'official'].includes(row.origin) && !view.assembly.skills.some(item => item.id === row.id))
      .map(({ id, mode, origin }) => ({ id, mode, origin })),
  ] };
  return { ...view, ...variableView, ...(issue && !advisory && { launchBlocked: issue }),
    ...(assembly && { assembly }), ...(selection?.assemblySize && { assemblySize: selection.assemblySize }),
    ...(view.native && issue && { native: { ...view.native,
      ...(advisory ? { warnings: [...(view.native.warnings ?? []), issue] } : { status: 'blocked' }) } }) };
}
const capabilityLabels = {
  rules: 'Rules', instructions: 'Instructions', skills: 'Skills', mcp: 'MCP', hooks: 'Hooks',
  subagents: 'Subagents', workflows: 'Workflows',
};

function table(headers, rows) {
  const values = [headers, ...rows];
  const widths = headers.map((_, index) => Math.max(...values.map(row => row[index]?.length ?? 0)));
  return values.map(row => headers.map((_, index) => (row[index] ?? '').padEnd(widths[index])).join('  ').trimEnd());
}

const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });
const wide = /[\p{Emoji_Presentation}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{20000}-\u{3ffff}]/u;
const widthOf = segment => /[\uFE0F]/u.test(segment) || wide.test(segment) ? 2 : 1;
function clip(text, limit) {
  let width = 0, value = '';
  for (const { segment } of graphemes.segment(text)) {
    width += widthOf(segment);
    if (width > limit - 1) {
      if (width === limit && value.length + segment.length === text.length) return text;
      return value + '…';
    }
    value += segment;
  }
  return text;
}

function nameCell(text, width) {
  const value = clip(text, width);
  const used = [...graphemes.segment(value)].reduce((sum, { segment }) => sum + widthOf(segment), 0);
  return value + ' '.repeat(width - used);
}

function capabilityTable(result, terminalWidth, expanded) {
  const gap = terminalWidth < 85 ? ' ' : '  ';
  const sections = [];
  for (const [kind, entries] of Object.entries(result.entries)) {
    if (!expanded[kind]) continue;
    const hasMode = entries.some(({ mode }) => mode);
    const visible = kind === 'skills';
    const headers = ['NAME', 'SOURCE', ...(hasMode ? ['MODE'] : []), ...(visible ? ['VISIBLE'] : []),
      'ORIGIN', 'LAST MODIFIED', 'DESCRIPTION'];
    const rows = entries.map(({ id, file, mode, required, source, metadata }) => [
      id ?? file, source, ...(hasMode ? [required ? 'required' : mode ?? '-'] : []),
      ...(visible ? [mode === 'visible' ? '1' : ['explicit', 'disabled'].includes(mode) ? '0' : '-'] : []),
      metadata.origin ?? '-', metadata.lastModified ?? '-', metadata.description ?? '-',
    ]);
    if (kind === 'hooks' && result.requireNativeHooks.value) {
      rows.push(['Require native Hooks', result.requireNativeHooks.sources.join(', '), ...(hasMode ? ['-'] : []), '-', '-', '-']);
    }
    if (rows.length) {
      const middleWidths = headers.slice(1, -1).map((header, idx) =>
        Math.max(header.length, ...rows.map(row => row[idx + 1].length)));
      const fixedWidth = 2 + gap.length * (headers.length - 1) + middleWidths.reduce((a, b) => a + b, 0);
      sections.push({ kind, headers, rows, middleWidths, fixedWidth });
    }
  }
  const lastHeader = 'DESCRIPTION'.length;
  const nameWidth = Math.max(4, Math.min(30, terminalWidth - lastHeader - Math.max(0, ...sections.map(s => s.fixedWidth))));
  return sections.flatMap(({ kind, headers, rows, middleWidths, fixedWidth }) => {
    const lastWidth = Math.max(1, terminalWidth - nameWidth - fixedWidth);
    const rendered = [headers, ...rows].map((row, index) => '  ' + [
      nameCell(row[0], nameWidth),
      ...middleWidths.map((width, col) => row[col + 1].padEnd(width)),
      index ? clip(row.at(-1), lastWidth) : row.at(-1),
    ].join(gap));
    return ['', capabilityLabels[kind] + ':', ...rendered];
  });
}

const oneLine = value => String(value).replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim();

function printSummary(lines, action, { clipWidth = true, redact = identity } = {}) {
  const limit = 25;
  const shown = lines.length > limit ? [...lines.slice(0, limit - 1), `${lines.length - limit + 1} more. See acm ${action} --json.`] : lines;
  const width = process.stdout.columns || 120;
  console.log(shown.map(line => {
    const safe = oneLine(redact(line));
    return (line.startsWith('  ') ? '  ' : '') + (clipWidth ? clip(safe, width - (line.startsWith('  ') ? 2 : 0)) : safe);
  }).join('\n'));
}

function countNames(label, rows, qualifier = '') {
  const names = rows.map(row => typeof row === 'string' ? row : row.file ?? row.id ?? row.name);
  const width = process.stdout.columns || 120;
  const prefix = `${label} ${names.length}${qualifier}`;
  for (let count = Math.min(5, names.length); count > 0; count--) {
    const extra = names.length > count ? ` (+${names.length - count})` : '';
    const line = `${prefix} · ${names.slice(0, count).join(', ')}${extra}`;
    if (line === clip(line, width)) return line;
  }
  return prefix;
}

function printDescription(result, opts) {
  const { entries } = result;
  const lines = [`Env ${result.name}${result.description ? ` · ${result.description}` : ''}`];
  for (const [kind, title] of Object.entries(capabilityLabels)) {
    const rows = entries[kind] ?? [];
    if (kind === 'skills') {
      const origins = [...skillOrigins, 'unknown'].map(origin => `${origin} ${rows.filter(row => row.origin === origin).length}`);
      lines.push(`${title} ${rows.length} · ${origins.join(' · ')}`);
    } else {
      lines.push(countNames(title, rows, kind === 'hooks' && result.requireNativeHooks.value ? ' (native required)' : ''));
    }
  }
  lines.push(countNames('launch.env', result.launchVariables ?? []));
  printSummary(lines, `desc ${result.name}`);
  const details = capabilityTable(result, process.stdout.columns || 120, opts);
  if (details.length) console.log(details.join('\n'));
}

export function printRegistry(result, variables, redact) {
  const { assembly } = result;
  const lines = [countNames('Envs', result.envs)];
  if (!assembly) lines.push(countNames('Skills', Object.keys(result.registry)), countNames('Hooks', Object.keys(result.hooks)),
    countNames('Tools', Object.keys(result.tools)), countNames('Instructions', Object.keys(result.instructions)));
  lines.push(countNames('Projects', result.projects), countNames('Roles', result.roles));
  if (result.codexContracts) lines.push(countNames('Codex contracts', result.codexContracts));
  if (assembly) {
    lines.push('Common env');
    for (const [kind, title] of Object.entries(capabilityLabels)) {
      const rows = ['rules', 'instructions'].includes(kind) ? [assembly[kind]].filter(Boolean) :
        kind === 'hooks' ? assembly.hooks.selection : assembly[kind];
      lines.push(countNames(title, rows ?? [], kind === 'hooks' && assembly.hooks.require_native ? ' (native required)' : ''));
    }
    lines.push(countNames('launch.env', variables));
  }
  printSummary(lines, 'registry', { redact });
}

function describeIssue({ kind, name, reason, file, detail, profile }) {
  const subject = [profile, `${kind} ${name}`].filter(Boolean).join(' · ');
  const description = {
    missing: `${file ?? 'source file'} is missing`,
    'missing-mcp-executable': `program ${detail} is missing or not executable`,
    'no-verified-portable-location': 'no portable location is configured',
    'nonportable-dependency': 'dependency falls outside the exportable files',
  }[reason] ?? detail ?? reason.replaceAll('-', ' ');
  return `  ${subject} · ${description}`;
}

function printDeviceReport(action, opts, result) {
  if (action === 'check') {
    const lines = [`Env ${result.name} · ${result.status === 'ready' ? 'ready' : 'blocked'} on this device`,
      ...result.missing.map(describeIssue)];
    if (result.launchVariables?.length) lines.push(countNames('launch.env', result.launchVariables));
    return printSummary(lines, `check ${result.name}`);
  }
  if (action === 'remove') {
    if (result.status === 'removed') return console.log(`Removed env ${result.name} · ${result.path}`);
    if (result.status === 'unchanged') return console.log(`Env ${result.name} is already absent · ${result.path}`);
    const references = result.references.slice(0, 20).map(file => `  ${file}`);
    if (result.references.length > references.length) {
      references.push(`  ${result.references.length - references.length} more. See acm remove ${result.name} --json.`);
    }
    if (!references.length) references.push('  No matching .env found');
    return printSummary([`Plan to remove env ${result.name}`, `  ${result.path}`,
      '.env references in the current project and its parent directories', ...references,
      `Run acm remove ${result.name} --yes to delete the file.`], `remove ${result.name}`, { clipWidth: false });
  }
  if (action === 'export') {
    const lines = result.status === 'exported' ? [`Exported ${opts.output} · ${result.profiles.length} envs · ${result.skills.length} Skills · ${result.files} files`] :
      ['Export blocked by portable asset requirements', ...result.missing.map(describeIssue)];
    return printSummary(lines, 'export');
  }
  printOperation(action, result);
}

export function printOperation(action, result, redact) {
  const lines = [[action, result.status ?? (result.removed ? 'removed' : result.created ? 'created' : ''), result.name ?? result.id].filter(Boolean).join(' ')];
  for (const key of ['directory', 'destination', 'entry', 'backup', 'digest', 'sha256']) {
    if (typeof result[key] === 'string') lines.push(`${key} · ${result[key]}`);
  }
  for (const [key, title] of [['envCount', 'Envs'], ['installed', 'Installed'], ['reused', 'Reused'], ['results', 'Results'], ['incomplete', 'Incomplete envs']]) {
    if (typeof result[key] === 'number') lines.push(`${title} ${result[key]}`);
    if (Array.isArray(result[key])) lines.push(`${title} ${result[key].length}`);
  }
  if (Array.isArray(result.missing)) lines.push(...result.missing.map(describeIssue));
  if (Array.isArray(result.issues)) lines.push(...result.issues.map(issue => `  ${issue}`));
  if (action === 'diff') {
    lines.push(`Previous ${result.previous ?? 'empty plan'}`, `Desired ${result.desired}`,
      `Changes · ${result.files.length} files · ${result.modes.length} Skill modes · ${result.hooks.length} Hooks`);
    if (result.assembly) lines.push(countNames('Changed configuration sections', Object.keys(result.assembly)));
  }
  printSummary(lines, action, { redact });
}

export function printDevice(action, opts, result) {
  if (['list', 'export'].includes(action) && result.profiles && opts.json) {
    return outputJson({ ...result, envs: result.profiles });
  }
  if (opts.json) return outputJson(result);
  if (action === 'list') {
    const profiles = result.profiles.filter(row => !row.issue);
    if (opts.names) {
      for (const { name } of profiles) console.log(name);
    } else if (profiles.length) {
      printSummary(table(['NAME', 'DESCRIPTION'], profiles.map(({ name, description }) => [name, description])), 'list');
    }
    return;
  }
  if (action === 'describe') return printDescription(result, opts);
  return printDeviceReport(action, opts, result);
}
