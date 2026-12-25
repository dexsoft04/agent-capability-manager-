#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { AcmError, defaultDevicePath, defaultPolicyPath, engines, hasCommonPolicy, isId, readUserConfig, requireThat, resolveSelection, validateDevice } from '../core/config.mjs';
import { codexProfileOption, contamination, isCodexProfile } from '../core/adapters.mjs';
import { compare, doctor, linkSkill, prepare, requireTrustedConfiguration, skillDestination, withWorkspaceTrust } from '../core/plan.mjs';
import { distribute } from '../core/distribution.mjs';
import { portable } from '../core/portable.mjs';
import { codexProjectionIssue, run } from '../core/run.mjs';
import { dailyPlan, probeDaily, runDaily } from '../core/daily-native.mjs';
import { SessionStore } from '../core/store.mjs';
import { assembleCodex } from '../core/codex-assembly.mjs';
import { hasAssemblyRequests, mergeAssemblyLayers, selectedEnvLayers } from '../core/assembly.mjs';
import { applyLaunchKeys, launchDeclarations, launchKeyHelper, launchVariableView, managedLaunchVariables,
  overlayLaunchVariables, readLaunchDevice, readLaunchPolicy, runProgram } from '../core/program-launch.mjs';
import { helpRequest, normalizeOutputArgs, printHelp } from '../core/cli-help.mjs';
import { advancedGroups, commands, exitCodes, quickStart, root } from '../core/cli-commands.mjs';
import { initConfiguration, printCurrentSelection } from '../core/cli-start.mjs';
import { printPreview } from '../core/cli-preview.mjs';
import { launchPathRedactor, projectLaunchSelection } from '../core/project-env.mjs';
import { acmVersionLabel, describeNativeArgs, launchBanner, readAcmVersion } from '../core/launch-output.mjs';
import { engineEntry } from '../core/engine-entry.mjs';
import { skillOrigins } from '../core/assembly-size.mjs';

const contextFlags = ['policy', 'device', 'project', 'env', 'engine', 'workspace', 'role', 'json'];
const flags = Object.freeze({ init: ['env', 'json'], registry: ['policy', 'json'], resolve: [...contextFlags, 'simulate', 'alias'],
  doctor: contextFlags, preview: [...contextFlags, 'entry', 'skills', 'mcp', 'hooks'], diff: [...contextFlags, 'against'], apply: [...contextFlags, 'expect'],
  run: [...contextFlags.filter(key => key !== 'json'), 'expect', 'auth', 'native', 'allow-limited', 'quiet'],
  rollback: ['session', 'json'], install: ['source', 'expect', 'npx', 'dry-run', 'json'],
  update: ['source', 'expect', 'npx', 'dry-run', 'json'], 'link-skill': ['kind', 'id', 'device', 'json'],
  'asset-path': ['kind', 'id', 'device', 'json'] });
const booleans = new Set(['dry-run', 'simulate', 'auth', 'native', 'allow-limited', 'json', 'quiet', 'skills', 'mcp', 'hooks']);
const requiredFlags = { apply: ['engine'], doctor: ['engine'], diff: ['engine'], run: ['engine'], rollback: ['session'],
  'asset-path': ['kind', 'id'], 'link-skill': ['kind', 'id'], install: ['source'] };
function parse([action, ...args], launch = false) {
  requireThat(Object.hasOwn(flags, action), 'Unknown command. Run acm --help.', 'USAGE');
  const opts = {};
  let prompt, previewArgv;
  while (args.length) {
    const token = args.shift();
    if (action === 'init') {
      requireThat(['--env', '--json'].includes(token), 'Use acm init or acm init --env NAME.', 'USAGE');
    }
    if (token === '--') {
      if (action === 'preview' && (opts.engine || opts.entry)) previewArgv = nativeArgv(args);
      else {
        requireThat(action === 'run' && args.length === 1, '-- 后只接受一个 prompt，或用 preview --engine 标注原生参数', 'USAGE');
        [prompt] = args;
      }
      break;
    }
    const profile = codexProfileOption(token);
    if (profile) {
      requireThat(flags[action].includes('engine') && !Object.hasOwn(opts, 'codexProfile'), '仅 Codex 选择命令接受一次引擎 profile 选项', 'USAGE');
      opts.codexProfile = profile[1] ?? profile[2] ?? args.shift();
      requireThat(isCodexProfile(opts.codexProfile), '引擎 profile 名须为安全的单段文件名，不能传路径', 'USAGE');
      continue;
    }
    const key = token === '--acm-profile' ? 'env' : token.slice(2);
    const multiple = key === 'env' && (launch || action === 'preview');
    requireThat(!/^--bot(?:=|$)/.test(token), '不再接受 --bot；请审阅旧 Bot 覆盖/限制后改选 --env 或 --project。见 docs/configuration.md', 'BOT_MIGRATION');
    requireThat(token.startsWith('--') && flags[action].includes(key) && (multiple || !Object.hasOwn(opts, key)), '不支持或重复的命令参数', 'USAGE');
    if (booleans.has(key)) opts[key] = true;
    else {
      requireThat(args.length && !args[0].startsWith('--') && args[0].length > 0, `--${key} 缺少参数`, 'USAGE');
      if (multiple) (opts.env ??= []).push(args.shift());
      else opts[key] = args.shift();
    }
  }
  for (const key of requiredFlags[action] ?? []) requireThat(opts[key], `${action} requires --${key}`, 'USAGE');
  return { action, opts, prompt, previewArgv };
}
function parseDeviceEntry([action, ...args]) {
  if (action === 'desc') action = 'describe';
  const allowed = {
    list: ['source', 'names', 'long', 'origin', 'json'], describe: ['source', 'origin', 'skills', 'mcp', 'hooks', 'json'],
    check: ['engine', 'locations', 'json'],
    apply: ['source', 'common', 'assets', 'locations', 'json'], remove: ['yes', 'dry-run', 'json'], export: ['output', 'locations', 'json'],
    import: ['source', 'force', 'locations', 'json'], 'undo-import': ['locations', 'json'],
  }[action];
  const opts = {};
  if (['describe', 'remove', 'check', 'undo-import'].includes(action)) {
    const name = args.shift();
    requireThat(action === 'undo-import' ? Boolean(name) : isId(name), `${action} requires a valid name`, 'USAGE');
    opts.name = name;
  }
  while (args.length) {
    const token = args.shift();
    const key = token === '-f' ? 'force' : token.slice(2);
    requireThat((token.startsWith('--') || token === '-f') && allowed.includes(key) && !Object.hasOwn(opts, key),
      'Unsupported or repeated option', 'USAGE');
    if (booleans.has(key) || ['names', 'long', 'force', 'yes'].includes(key)) opts[key] = true;
    else {
      requireThat(args.length && args[0] && !args[0].startsWith('-'), `--${key} requires an argument`, 'USAGE');
      opts[key] = args.shift();
    }
  }
  requireThat(['json', 'names', 'long'].filter(key => opts[key]).length <= 1, '--names, --long and --json cannot be used together', 'USAGE');
  requireThat(opts.origin === undefined || [...skillOrigins, 'self-developed'].includes(opts.origin),
    '--origin must be self, third-party, plugin, or official', 'USAGE');
  requireThat(opts.engine === undefined || ['codex', 'pi', 'claude'].includes(opts.engine),
    'Check accepts codex, pi, or claude.', 'USAGE');
  requireThat(!opts.yes || !opts['dry-run'], '--yes and --dry-run cannot be used together', 'USAGE');
  if (['apply', 'import'].includes(action)) requireThat(opts.source, `${action} requires --source`, 'USAGE');
  if (action === 'export') requireThat(opts.output, 'export requires --output', 'USAGE');
  return { action, opts: { ...opts, dryRun: opts['dry-run'] }, deviceAction: true };
}

function nativeArgv(args) {
  requireThat(args.every(arg => typeof arg === 'string' && !arg.includes('\0')),
    'Native arguments must be strings without NUL characters.', 'LAUNCH_SYNTAX');
  return args;
}

function parseEntry(args) {
  const [action, ...rest] = args;
  if (['list', 'desc', 'describe', 'remove', 'check', 'export', 'import', 'undo-import'].includes(action) ||
      (action === 'apply' && (!rest.length || rest.includes('--source') || rest.includes('--assets') || rest.includes('--common') || rest.includes('--locations')))) {
    return parseDeviceEntry(args);
  }
  if (Object.hasOwn(flags, action)) return parse(args);
  const boundary = args.indexOf('--');
  const program = args[boundary + 1];
  requireThat(boundary >= 0 && program && !program.startsWith('-'),
    'Expected acm [--quiet] [--env NAME] -- PROGRAM [native arguments...].', 'LAUNCH_SYNTAX');
  const entry = engineEntry(program);
  if ((!engines.includes(program) || program === 'dsh') && !entry) {
    const prefix = args.slice(0, boundary);
    const env = [];
    let quiet = false;
    while (prefix.length) {
      const flag = prefix.shift();
      if (flag === '--quiet' && !quiet) {
        quiet = true;
        continue;
      }
      const names = prefix.shift();
      requireThat(flag === '--env' && names && !names.startsWith('-'),
        'Ordinary programs accept --env NAME and --quiet before --.', 'LAUNCH_SYNTAX');
      env.push(names);
    }
    return { action: 'program', opts: { env: env.length ? env : undefined, quiet }, program, programArgs: nativeArgv(args.slice(boundary + 2)) };
  }
  const engine = entry?.engine ?? program;
  const prefix = args.slice(0, boundary), normalized = [];
  const options = new Set(['--policy', '--device', '--workspace', '--env', '--acm-profile', '--profile', '--project', '--role', '--expect', '--auth', '--native', '--allow-limited', '--quiet']);
  while (prefix.length) {
    const flag = prefix.shift();
    requireThat(options.has(flag), '首个 -- 之前只能使用 ACM 启动选项；原生参数请放在 AGENT 之后', 'LAUNCH_SYNTAX');
    normalized.push(flag === '--profile' ? '--env' : flag);
    if (!booleans.has(flag.slice(2))) {
      requireThat(prefix.length && !prefix[0].startsWith('-'), `${flag} 缺少 ACM 参数`, 'LAUNCH_SYNTAX');
      normalized.push(prefix.shift());
    }
  }
  return { ...parse(['run', ...normalized, '--engine', engine], true), entry, agentArgv: nativeArgv(args.slice(boundary + 2)) };
}
let redactLaunchPath = value => value;

function outputJson(data) {
  const context = data.context;
  // Keep the plan digest and persisted contexts independent of CLI field aliases.
  const result = context?.acmProfile ? { ...data, context: { ...context, env: context.acmProfile } } : data;
  console.log(JSON.stringify(result, (key, value) => key === 'dotenvPath' ? value : redactLaunchPath(value), 2));
}
function engineView(view, engine, variableView) {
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

function printSummary(lines, action, { clipWidth = true } = {}) {
  const limit = 25;
  const shown = lines.length > limit ? [...lines.slice(0, limit - 1), `${lines.length - limit + 1} more. See acm ${action} --json.`] : lines;
  const width = process.stdout.columns || 120;
  console.log(shown.map(line => {
    const safe = oneLine(redactLaunchPath(line));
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

function printRegistry(result, variables) {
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
  printSummary(lines, 'registry');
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

function printOperation(action, result) {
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
  printSummary(lines, action);
}

function outputDevice(action, opts) {
  const result = portable(action, opts);
  if (result.status === 'incomplete' || result.status === 'interrupted') process.exitCode = 2;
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

let humanErrors = false;
async function main() {
  requireThat(Number(process.versions.node.split('.')[0]) >= 22, '需要 Node.js 22 或更新版本');
  const args = normalizeOutputArgs(process.argv.slice(2), requireThat);
  const boundary = args.indexOf('--');
  const prefix = boundary === -1 ? args : args.slice(0, boundary);
  humanErrors = (!args.length || args[0] === 'describe' || Object.hasOwn(commands, args[0]) && !['run', 'help'].includes(args[0])) &&
    !prefix.includes('--json');
  if (!args.length) return printCurrentSelection();
  if (args.length === 1 && args[0] === '--version') {
    const version = readAcmVersion();
    return console.log(version.buildDate ? acmVersionLabel(version) : version.version);
  }
  const help = helpRequest(args, root, commands, requireThat, { advancedHelp: true, helpCommand: true });
  if (help) {
    if (help.command === root && !help.json && !help.advanced) return console.log(quickStart);
    return printHelp(help, { root, commands, exitCodes, advancedGroups });
  }
  const { action, opts: { skills, mcp, hooks, ...opts }, prompt, previewArgv, agentArgv,
    deviceAction, program, programArgs, entry: parsedEntry } = parseEntry(args);
  if (action === 'init') {
    const result = initConfiguration(opts.env);
    if (opts.json) return outputJson(result);
    const detail = result.status === 'created' ? 'Created' : 'Already exists';
    return console.log(`${detail} ${result.path}. Next, run ${result.next}`);
  }
  if (action === 'program') {
    const selection = projectLaunchSelection(opts.env);
    const beforeLaunch = launchBanner(program, programArgs, selection, opts.quiet);
    process.exitCode = await runProgram(program, programArgs, selection.names, { dotenv: selection.launchVariables, beforeLaunch });
    return;
  }
  if (deviceAction) return outputDevice(action, { ...opts, skills, mcp, hooks });
  const useProjectEnv = agentArgv !== undefined || (action === 'preview' && !opts.project);
  const projectEnv = useProjectEnv ? projectLaunchSelection(opts.env) : undefined;
  const names = projectEnv?.names ?? (Array.isArray(opts.env) ? opts.env : opts.env === undefined ? [] : [opts.env]);
  const profile = names.at(-1);
  const dotenv = projectEnv?.launchVariables ?? [];
  const entryName = parsedEntry?.program ?? opts.entry;
  if (opts.entry) {
    const previewEntry = engineEntry(opts.entry, overlayLaunchVariables(process.env, dotenv));
    requireThat(previewEntry && (!opts.engine || opts.engine === previewEntry.engine),
      'The selected entry could not be verified as this engine.', 'ENGINE_ENTRY');
    opts.engine = previewEntry.engine;
  }
  const dailyEngine = ['pi', 'claude'].includes(opts.engine);
  const dailyLaunch = dailyEngine && agentArgv !== undefined && !opts.native && !opts.auth && !opts.project;
  const dailyPreview = dailyEngine && ['preview', 'doctor'].includes(action) &&
    !opts.simulate && !opts.project;

  if (['install', 'update'].includes(action)) {
    const result = distribute(action, opts);
    return (opts.json ? outputJson : data => printOperation(action, data))({ ...result, envCount: result.profiles });
  }
  if (action === 'rollback') {
    const result = new SessionStore().rollback(opts.session);
    return opts.json ? outputJson(result) : printOperation(action, result);
  }
  const policyPath = opts.policy ? path.resolve(opts.policy) : defaultPolicyPath();
  const beforeLaunch = agentArgv === undefined ? undefined : launchBanner(opts.engine, agentArgv, projectEnv, opts.quiet);
  const engineSelectionOnly = ['codex', 'pi', 'claude'].includes(opts.engine) &&
    Object.keys(opts).every(key => ['engine', 'entry', 'env', 'json', 'quiet'].includes(key));
  const standardEntry = agentArgv !== undefined && engineSelectionOnly;
  const resolveEntry = ambient => {
    if (!entryName) return;
    const entry = engineEntry(entryName, ambient);
    requireThat(entry?.engine === opts.engine, 'The native wrapper could not be verified in the launch environment.', 'ENGINE_ENTRY');
    return entry;
  };
  if (standardEntry && profile === undefined && !hasCommonPolicy(policyPath)) {
    const entry = resolveEntry(overlayLaunchVariables(process.env, dotenv));
    process.exitCode = await runProgram(opts.engine, agentArgv, names, { unmanagedEngine: true, dotenv, beforeLaunch, entry });
    return;
  }
  const devicePath = opts.device ? path.resolve(opts.device) : defaultDevicePath(policyPath, { explicit: Boolean(opts.policy) });
  const hasDevice = Boolean(fs.lstatSync(devicePath, { throwIfNoEntry: false }));
  if (action === 'asset-path' || action === 'link-skill') {
    requireThat(isId(opts.id), '技能 ID 需要安全的目录名');
    const device = readUserConfig(devicePath, 'device');
    requireThat(device?.version === 1 && device.platform === process.platform, '设备 TOML 版本或平台无效');
    requireTrustedConfiguration(device, devicePath);
    const result = (action === 'asset-path' ? skillDestination : linkSkill)(device, opts.kind, opts.id);
    return opts.json ? outputJson(result) : printOperation(action, result);
  }
  const loadOptions = { devicePath, explicitPolicy: Boolean(opts.policy), allProfiles: action === 'registry' };
  const { policy, profileFiles, resolvedPolicy, commonPresent, commonDescription, profileDescriptions } = readLaunchPolicy(names, policyPath, loadOptions);
  const conflicts = action === 'preview' ? [] : undefined;
  const layers = policy.version === 2 ? selectedEnvLayers(policy, names) : [];
  const assembly = layers.length ? mergeAssemblyLayers(layers, conflicts) : undefined;
  const output = opts.json ? outputJson : (report, device) => {
    if (action === 'registry') return printRegistry(report, launchVariables);
    if (!['preview', 'doctor', 'resolve'].includes(action)) return printOperation(action, report);
    const description = names.length ? names.map(name => profileDescriptions?.[name]).filter(Boolean).join(' · ') : commonDescription;
    printPreview(report, { flags: { skills, mcp, hooks }, layers, assembly, device, description, action, redact: redactLaunchPath });
  };
  const variables = launchDeclarations(policy, names, dotenv, conflicts);
  const ambient = overlayLaunchVariables(overlayLaunchVariables(process.env, variables), dotenv);
  const entry = resolveEntry(ambient);
  const nativeAmbient = entry?.root ? overlayLaunchVariables(ambient, [[entry.key, entry.root]]) : ambient;
  redactLaunchPath = launchPathRedactor([...variables, ...dotenv]);
  const launchVariables = launchVariableView(variables, projectEnv?.variables ?? dotenv);
  const variableView = {
    ...(entry && { entry: { program: entry.program, engine: entry.engine } }),
    ...(launchVariables.length && { launchVariables }),
    ...(previewArgv !== undefined && { nativeArguments: describeNativeArgs(opts.engine, previewArgv) }),
    ...(conflicts && { selection: { envs: names.map(name => ({ name, source: projectEnv?.source ?? 'cli' })),
      dotenvPath: projectEnv?.dotenvPath ?? null, conflicts } }),
  };
  const deviceInput = opts.device ? readLaunchDevice(devicePath, 'DEVICE_REQUIRED') : undefined;
  let engineDevice;
  const nativeOnly = policy.version === 2 && !hasAssemblyRequests(assembly);
  const dshPreview = opts.engine === 'dsh' && previewArgv !== undefined && !opts.project && !opts.simulate;
  const nativeInspect = action === 'preview' && (engineSelectionOnly || dshPreview);
  if ((nativeOnly || dshPreview) && (standardEntry || nativeInspect)) {
    engineDevice = hasDevice && (commonPresent || profile !== undefined) ? readLaunchDevice(devicePath, 'DEVICE_REQUIRED') : undefined;
    const configured = engineDevice?.engines?.[opts.engine]?.executable;
    if (entry || !configured || dshPreview || dailyEngine && process.platform !== 'linux') {
      if (standardEntry) {
        if (configured) validateDevice(engineDevice, policy, { platform: process.platform });
        process.exitCode = await runProgram(opts.engine, agentArgv, names,
          { unmanagedEngine: true, policyPath, policy, device: configured ? engineDevice : undefined, devicePath, dotenv, beforeLaunch, entry });
      } else {
        launchKeyHelper(variables, policyPath, devicePath);
        output({ engine: opts.engine, ...(profile && { env: profile }), mode: 'native-launch',
          ...(opts.engine !== 'dsh' && { pollution: contamination(opts.engine, process.cwd(), nativeAmbient) }),
          launchVariables, ...variableView, executionAllowed: false });
      }
      return;
    }
  }
  if (action === 'registry') {
    const envs = Object.keys(policy.acmProfiles ?? {});
    output({ registry: policy.registry ?? {}, hooks: policy.hooks ?? {}, tools: policy.tools ?? {}, instructions: policy.instructions ?? {},
      projects: Object.keys(policy.projects ?? {}), roles: policy.roles ?? [],
      ...(policy.version === 2 ? { version: 2, assembly: resolveSelection(policy, undefined, {}).assembly } : {}),
      ...(policy.codexContracts ? { codexContracts: Object.keys(policy.codexContracts) } : {}), envs, acmProfiles: envs });
    return;
  }
  requireThat(!opts.project || !names.length, '--project 和 --env 不能并用', 'ACM_PROFILE');
  if (opts.expect) requireThat(/^[a-f0-9]{64}$/.test(opts.expect), '--expect 需要预览中的 64 位 SHA-256');
  const staticOnly = opts.simulate || (['resolve', 'preview'].includes(action) && (!opts.engine || !hasDevice && policy.version !== 2));
  requireThat(staticOnly || !opts.alias, '--alias 仅用于静态模拟；本机真实工作区按规范路径匹配');
  requireThat(!opts.codexProfile || (opts.engine === 'codex' && !staticOnly), '引擎 profile 仅用于本机 Codex，不参与静态预览');
  const context = { project: opts.project, acmProfile: profile, ...(names.length > 1 && { acmEnvs: names }), engine: opts.engine, role: opts.role,
    workspace: path.resolve(opts.workspace ?? process.cwd()), codexProfile: opts.codexProfile,
    ...(entry?.profile && { entryProfile: entry.profile }) };
  if (staticOnly) {
    const device = opts.device ? deviceInput : undefined;
    const selection = resolveSelection(policy, device, { ...context, alias: opts.alias ?? null });
    if (selection.codex) selection.codexAssembly = assembleCodex(selection.codex).summary;
    let previewDevice = device;
    if (action === 'preview' && !opts.json && assembly && hasDevice && !previewDevice) {
      try { previewDevice = readLaunchDevice(devicePath, 'DEVICE_REQUIRED'); }
      catch { /* Advisory metadata is unavailable. */ }
    }
    output({ ...selection, ...(action === 'preview' && selection.assembly && { assembly: { ...selection.assembly,
      skills: selection.assembly.skills.map(row => ({ ...row, origin: 'unknown' })) } }),
      ...variableView, simulation: true, authorization: 'not-checked', executionAllowed: false }, previewDevice);
    if (selection.issues.length) process.exitCode = 2;
    return;
  }
  requireThat(opts.engine && (hasDevice || policy.version === 2), '装配/运行需要 --engine 和可信设备 TOML', 'DEVICE_REQUIRED');
  const trustDevice = input => policy.version === 2 ? withWorkspaceTrust(input, context) : input;
  const localDevice = deviceInput ?? engineDevice ?? (hasDevice ? readLaunchDevice(devicePath, 'DEVICE_REQUIRED') : undefined);
  const device = trustDevice(validateDevice(localDevice ?? { version: 1, platform: process.platform }, policy, { platform: process.platform }));
  const configRoot = path.dirname(resolvedPolicy);
  const configurationSources = [...(commonPresent ? [policyPath] : []), ...(localDevice ? [devicePath] : []), ...profileFiles];
  requireTrustedConfiguration(device, ...configurationSources);
  managedLaunchVariables(variables);
  launchKeyHelper(variables, policyPath, devicePath);
  const launchEnvironment = env => applyLaunchKeys(dotenv.length
    ? overlayLaunchVariables(Object.fromEntries(dotenv), Object.entries(env)) : env,
  variables, launchKeyHelper(variables, policyPath, devicePath));
  if (dailyLaunch && policy.version === 2) {
    requireThat(!opts.workspace && !opts.role && !opts.expect && !opts['allow-limited'],
      'The native Pi and Claude entry uses the current directory and accepts --env.', 'LAUNCH_SYNTAX');
  }
  if (dailyPreview && policy.version === 2) {
    const installed = action === 'doctor' ? probeDaily(device, context.engine, ambient) : undefined;
    const plan = dailyPlan(policy, device, context, nativeAmbient);
    const { view } = plan;
    if (installed) {
      view.installed = { version: installed.version, compatible: installed.compatible };
    }
    if (view.issues?.length) process.exitCode = 2;
    const pollution = contamination(opts.engine, context.workspace, nativeAmbient);
    return output({ ...view, pollution, ...variableView });
  }
  if (action === 'run') {
    const checkConfiguration = () => {
      const next = readLaunchPolicy(names, policyPath, loadOptions);
      const nextDevice = fs.lstatSync(devicePath, { throwIfNoEntry: false }) ? readLaunchDevice(devicePath, 'DEVICE_REQUIRED') : undefined;
      requireThat(next.resolvedPolicy === resolvedPolicy && next.commonPresent === commonPresent &&
        JSON.stringify(nextDevice) === JSON.stringify(localDevice),
        '启动前配置根或设备授权已改变', 'CONFIG_DRIFT');
      requireTrustedConfiguration(device, ...configurationSources);
      requireThat(JSON.stringify(next.policy) === JSON.stringify(policy), '启动前公共或命名配置已改变', 'CONFIG_DRIFT');
      if (projectEnv) requireThat(JSON.stringify(projectLaunchSelection(opts.env)) === JSON.stringify(projectEnv),
        'The project launch environment changed before launch.', 'CONFIG_DRIFT');
      if (entry) requireThat(JSON.stringify(resolveEntry(ambient)) === JSON.stringify(entry),
        'The native wrapper changed before launch.', 'CONFIG_DRIFT');
    };
    if (dailyLaunch && policy.version === 2) {
      process.exitCode = await runDaily(policy, device, context, agentArgv, checkConfiguration, ambient, launchEnvironment, beforeLaunch, entry, nativeAmbient);
      return;
    }
    process.exitCode = await run(policy, device, context, { auth: opts.auth, native: opts.native, expect: opts.expect, allowLimited: opts['allow-limited'],
      prompt, agentArgv, configRoot, configurationSources, checkConfiguration, ambient, nativeAmbient, entry, launchEnvironment, beforeLaunch });
    return;
  }
  if (action === 'doctor') {
    const info = engineView(doctor(policy, device, context,
      { configRoot, configurationSources, ambient, entryRoot: Boolean(entry?.root) }), opts.engine, variableView);
    output(info);
    if (info.issues.length || info.launchBlocked) process.exitCode = 2;
    return;
  }
  const plan = prepare(policy, device, context,
    { configRoot, configurationSources, ambient: nativeAmbient, entryRoot: Boolean(entry?.root) });
  const store = ['apply', 'diff'].includes(action) ? new SessionStore() : null;
  if (action === 'apply') return output(store.apply(plan, { expect: opts.expect }));
  if (action === 'diff') output(compare(opts.against ? store.verify(opts.against) : null, plan.view));
  else output(engineView(plan.view, opts.engine, variableView));
  if (plan.view.issues.length) process.exitCode = 2;
}

try { await main(); } catch (error) {
  // Never echo engine stderr, child environment or raw exceptions containing arbitrary paths/content.
  const safe = error instanceof AcmError ? error : new AcmError('IO', '本机操作失败；检查路径、权限和文件状态');
  const message = redactLaunchPath(safe.message);
  console.error(humanErrors ? `ACM ${safe.code}: ${message}` : JSON.stringify({ error: { code: safe.code, message } }));
  process.exitCode = { PROGRAM_NOT_FOUND: 127, PROGRAM_EXEC: 126 }[safe.code] ?? 2;
}
