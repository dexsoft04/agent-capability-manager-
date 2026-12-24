#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { AcmError, defaultDevicePath, defaultPolicyPath, engines, hasCommonPolicy, isId, readUserConfig, requireThat, resolveSelection, validateDevice } from '../core/config.mjs';
import { codexProfileOption, isCodexProfile } from '../core/adapters.mjs';
import { compare, doctor, linkSkill, prepare, requireTrustedConfiguration, skillDestination, withWin32DailyScope, withWorkspaceTrust } from '../core/plan.mjs';
import { distribute } from '../core/distribution.mjs';
import { portable } from '../core/portable.mjs';
import { codexProjectionIssue, run } from '../core/run.mjs';
import { dailyPlan, probeDaily, runDaily } from '../core/daily-native.mjs';
import { probeWindowsDaily, runWindowsDaily, windowsDailyPlan } from '../core/win32-daily.mjs';
import { SessionStore } from '../core/store.mjs';
import { assembleCodex } from '../core/codex-assembly.mjs';
import { hasAssemblyRequests, mergeAssembly } from '../core/assembly.mjs';
import { applyLaunchKeys, launchDeclarations, launchKeyHelper, launchVariableView, managedLaunchVariables,
  overlayLaunchVariables, readLaunchDevice, readLaunchPolicy, runProgram } from '../core/program-launch.mjs';

const usage = `Agent Capability Manager

Browse (read-only)
  acm list [--source LOCAL_DIR] [--names | --json]
  acm desc NAME [--source LOCAL_DIR] [--origin self-developed|third-party] [--json]
  acm list
  acm list --names
  acm desc devops
  acm desc devops --origin self-developed
  acm desc devops --origin third-party

List shows names and descriptions. Use --names for one bare name per line
or --json for structured data. Describe is an alias for desc.
SOURCE identifies the common or named env layer. ORIGIN uses verified asset
classification. LAST MODIFIED is the local definition's UTC date when
available from a source, as opposed to an ACM copy. VISIBLE is a configured
Skill value (1 default-visible; 0 explicit or disabled). A dash means unknown
or inapplicable. Inventory browsing does not verify native availability.

Check portable assets and launch declarations (read-only)
  acm check devops [--locations FILE.toml]

Install or remove one environment
  acm apply --source ./devops.toml [--common ./config.toml] [--assets ./skills]
  acm remove devops

Apply validates the common and named TOML, then installs missing Skill
packages from ./skills/NAME only when --assets explicitly names the source.
Remove deletes only the local environment TOML. Use --locations FILE.toml
for explicitly bound documents, definitions and Hook material. [roots] declares
this device’s destinations; optional [sources] supplies apply originals.

Move the whole control plane
  acm export --output ./environments.zip [--locations FILE.toml]
  acm import --source ./environments.zip [--locations FILE.toml]
  acm import --source ./environments.zip -f
  acm undo-import IMPORT_ID [--locations FILE.toml]

Import reports conflicts and incomplete environments. -f can replace
eligible content after saving the original. Use the returned import ID to
undo the batch where later changes and shared references permit it.

Start a program with the common config or a selected ACM env
  acm [--env NAME] -- PROGRAM [native arguments...]
  acm -- zsh
  acm -- sh
  acm -- bash
  acm --env devops -- git status --short
  acm preview --engine pi|claude [--env NAME]
  acm -- codex
  acm --env devops -- codex
  acm --env devops -- codex -p NATIVE_PROFILE

Pi and Claude receive the current directory and original arguments.
ACM reports selections that lack a verified session mapping.
The current directory is passed to native Codex on Linux.
Ordinary programs receive the configured launch variables and original arguments.
An unconfigured launch uses the caller's native process environment.
Named engines keep their native adapters. On Linux with
Codex 0.179.0 or 0.180.0, a session can reuse a matching, already-discovered standard
user Skill. Installation grants no launcher permissions. Unverified Workflow,
library-only Skill and environment rule projections remain blocked.
`;
const contextFlags = ['policy', 'device', 'project', 'acm-profile', 'engine', 'workspace', 'role'];
const flags = Object.freeze({ registry: ['policy'], resolve: [...contextFlags, 'simulate', 'alias'], doctor: contextFlags, preview: contextFlags,
  diff: [...contextFlags, 'against'], apply: [...contextFlags, 'expect'], run: [...contextFlags, 'expect', 'auth', 'native', 'allow-limited'], rollback: ['session'],
  install: ['source', 'expect', 'npx', 'dry-run'], update: ['source', 'expect', 'npx', 'dry-run'],
  'link-skill': ['kind', 'id', 'device'], 'asset-path': ['kind', 'id', 'device'] });
const booleans = new Set(['dry-run', 'simulate', 'auth', 'native', 'allow-limited']);
function parse([action, ...args]) {
  if (!action || action === '--help' || action === 'help' || action === '-h') return { action: 'help' };
  requireThat(Object.hasOwn(flags, action), '未知命令，请运行 acm --help');
  const opts = {};
  let prompt;
  while (args.length) {
    const token = args.shift();
    if (token === '--') {
      requireThat(action === 'run' && args.length === 1, '-- 后只接受一个 prompt');
      [prompt] = args;
      break;
    }
    const profile = codexProfileOption(token);
    if (profile) {
      requireThat(flags[action].includes('engine') && !Object.hasOwn(opts, 'codexProfile'), '仅 Codex 选择命令接受一次引擎 profile 选项');
      opts.codexProfile = profile[1] ?? profile[2] ?? args.shift();
      requireThat(isCodexProfile(opts.codexProfile), '引擎 profile 名须为安全的单段文件名，不能传路径');
      continue;
    }
    const key = token === '--env' ? 'acm-profile' : token.slice(2);
    requireThat(!/^--bot(?:=|$)/.test(token), '不再接受 --bot；请审阅旧 Bot 覆盖/限制后改选 --env 或 --project。见 docs/configuration.md', 'BOT_MIGRATION');
    requireThat(token.startsWith('--') && flags[action].includes(key) && !Object.hasOwn(opts, key), '不支持或重复的命令参数');
    if (booleans.has(key)) opts[key] = true;
    else {
      requireThat(args.length && !args[0].startsWith('--') && args[0].length > 0, `--${key} 缺少参数`);
      opts[key] = args.shift();
    }
  }
  return { action, opts, prompt };
}
function parseDeviceEntry([action, ...args]) {
  if (action === 'desc') action = 'describe';
  const allowed = {
    list: ['source', 'names', 'long', 'json'], describe: ['source', 'origin', 'json'], check: ['locations'],
    apply: ['source', 'common', 'assets', 'locations'], remove: ['dry-run'], export: ['output', 'locations'],
    import: ['source', 'force', 'locations'], 'undo-import': ['locations'],
  }[action];
  const opts = {};
  if (['describe', 'remove', 'check', 'undo-import'].includes(action)) {
    const name = args.shift();
    requireThat(action === 'undo-import' ? Boolean(name) : isId(name), `${action} requires a valid name`);
    opts.name = name;
  }
  while (args.length) {
    const token = args.shift();
    const key = token === '-f' ? 'force' : token.slice(2);
    requireThat((token.startsWith('--') || token === '-f') && allowed.includes(key) && !Object.hasOwn(opts, key),
      'Unsupported or repeated option');
    if (['json', 'names', 'long', 'force', 'dry-run'].includes(key)) opts[key] = true;
    else {
      requireThat(args.length && args[0] && !args[0].startsWith('-'), `--${key} requires an argument`);
      opts[key] = args.shift();
    }
  }
  requireThat(['json', 'names', 'long'].filter(key => opts[key]).length <= 1, '--names, --long and --json cannot be used together');
  requireThat(opts.origin === undefined || ['self-developed', 'third-party'].includes(opts.origin),
    '--origin must be self-developed or third-party');
  if (['apply', 'import'].includes(action)) requireThat(opts.source, `${action} requires --source`);
  if (action === 'export') requireThat(opts.output, 'export requires --output');
  return { action, opts: { ...opts, dryRun: opts['dry-run'] }, deviceAction: true };
}

function parseEntry(args) {
  const [action, ...rest] = args;
  if (['list', 'desc', 'describe', 'remove', 'check', 'export', 'import', 'undo-import'].includes(action) ||
      (action === 'apply' && (!rest.length || rest.includes('--source') || rest.includes('--assets') || rest.includes('--common') || rest.includes('--locations')))) {
    return parseDeviceEntry(args);
  }
  if (!args.length || Object.hasOwn(flags, args[0]) || ['help', '--help', '-h'].includes(args[0])) return parse(args);
  const boundary = args.indexOf('--');
  const program = args[boundary + 1];
  requireThat(boundary >= 0 && program && !program.startsWith('-'),
    'Expected acm [--env NAME] -- PROGRAM [native arguments...].', 'LAUNCH_SYNTAX');
  if (!engines.includes(program)) {
    const prefix = args.slice(0, boundary);
    requireThat(!prefix.length || prefix.length === 2 && prefix[0] === '--env' && !prefix[1].startsWith('-'),
      'Ordinary programs accept only --env NAME before --.', 'LAUNCH_SYNTAX');
    return { action: 'program', program, envName: prefix[1], programArgs: args.slice(boundary + 2) };
  }
  const engine = program;
  const prefix = args.slice(0, boundary), normalized = [];
  const options = new Set(['--policy', '--device', '--workspace', '--env', '--profile', '--project', '--role', '--expect', '--auth', '--native', '--allow-limited']);
  while (prefix.length) {
    const flag = prefix.shift();
    requireThat(options.has(flag), '首个 -- 之前只能使用 ACM 启动选项；原生参数请放在 AGENT 之后', 'LAUNCH_SYNTAX');
    normalized.push(flag === '--profile' ? '--acm-profile' : flag);
    if (!booleans.has(flag.slice(2))) {
      requireThat(prefix.length && !prefix[0].startsWith('-'), `${flag} 缺少 ACM 参数`, 'LAUNCH_SYNTAX');
      normalized.push(prefix.shift());
    }
  }
  return { ...parse(['run', ...normalized, '--engine', engine]), agentArgv: args.slice(boundary + 2) };
}
const output = (data) => console.log(JSON.stringify(data, null, 2));
function engineView(view, engine, variableView) {
  const issue = engine === 'codex' && codexProjectionIssue(view.assembly, view.native?.selection, view.engine?.version);
  return { ...view, ...variableView, ...(issue && { launchBlocked: issue }),
    ...(view.native && issue && { native: { ...view.native, status: 'blocked' } }) };
}
const capabilityLabels = {
  rules: 'Rules', instructions: 'Instructions', skills: 'Skills', workflows: 'Workflows',
  subagents: 'Roles', mcp: 'MCP', hooks: 'Hooks',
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
  const segments = [...graphemes.segment(text)];
  let width = 0, value = '';
  for (const { segment } of segments) {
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

function capabilityTable(result, terminalWidth) {
  const gap = terminalWidth < 85 ? ' ' : '  ';
  const sections = [];
  for (const [kind, entries] of Object.entries(result.entries)) {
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

function outputDevice(action, opts) {
  const result = portable(action, opts);
  if (result.status === 'incomplete' || result.status === 'interrupted') process.exitCode = 2;
  if (opts.json) return output(result);
  if (action === 'list') {
    const profiles = result.profiles.filter(row => !row.issue);
    if (opts.names) {
      for (const { name } of profiles) console.log(name);
    } else if (profiles.length) {
      console.log(table(['NAME', 'DESCRIPTION'], profiles.map(({ name, description }) => [name, description])).join('\n'));
    }
    return;
  }
  if (action !== 'describe') return output(result);

  const lines = [`Name: ${result.name}`];
  if (result.description) lines.push(`Description: ${result.description}`);
  const capabilities = capabilityTable(result, process.stdout.columns || 120);
  lines.push(...capabilities);
  if (result.launchVariables?.length) {
    lines.push('Launch variables', ...table(['NAME', 'SOURCE'], result.launchVariables.map(({ name, source }) => [name, source])));
  }
  if (!capabilities.length && !result.launchVariables?.length) {
    lines.push(opts.origin ? `No capabilities match origin: ${opts.origin}.` : 'No capability declarations.');
  }
  console.log(lines.join('\n'));
}

async function main() {
  requireThat(Number(process.versions.node.split('.')[0]) >= 22, '需要 Node.js 22 或更新版本');
  const { action, opts, prompt, agentArgv, deviceAction, program, envName, programArgs } = parseEntry(process.argv.slice(2));
  if (action === 'help') return console.log(usage.trimEnd());
  if (action === 'program') {
    process.exitCode = await runProgram(program, programArgs, envName);
    return;
  }
  if (deviceAction) return outputDevice(action, opts);
  const dailyEngine = ['pi', 'claude'].includes(opts.engine);
  const dailyLaunch = process.platform === 'linux' && dailyEngine && agentArgv !== undefined && !opts.native && !opts.auth && !opts.project;
  const dailyPreview = process.platform === 'linux' && dailyEngine && ['preview', 'doctor'].includes(action) &&
    !opts.simulate && !opts.project;

  if (['install', 'update'].includes(action)) return output(distribute(action, opts));
  if (action === 'rollback') return output(new SessionStore().rollback(opts.session));
  const policyPath = opts.policy ? path.resolve(opts.policy) : defaultPolicyPath();
  const profile = opts['acm-profile'];
  const standardEntry = agentArgv !== undefined && ['codex', 'pi', 'claude'].includes(opts.engine) &&
    Object.keys(opts).every(key => ['engine', 'acm-profile'].includes(key));
  if (standardEntry && profile === undefined && !hasCommonPolicy(policyPath)) {
    process.exitCode = await runProgram(opts.engine, agentArgv, undefined, { unmanagedEngine: true });
    return;
  }
  const devicePath = opts.device ? path.resolve(opts.device) : defaultDevicePath(policyPath, { explicit: Boolean(opts.policy) });
  const hasDevice = Boolean(fs.lstatSync(devicePath, { throwIfNoEntry: false }));
  if (action === 'asset-path' || action === 'link-skill') {
    requireThat(isId(opts.id), '技能 ID 需要安全的目录名');
    const device = readUserConfig(devicePath, 'device');
    requireThat(device?.version === 1 && device.platform === process.platform, '设备 TOML 版本或平台无效');
    requireTrustedConfiguration(device, devicePath);
    return output((action === 'asset-path' ? skillDestination : linkSkill)(device, opts.kind, opts.id));
  }
  const loadOptions = { devicePath, explicitPolicy: Boolean(opts.policy), allProfiles: action === 'registry' };
  const { policy, profileFiles, resolvedPolicy, commonPresent } = readLaunchPolicy(profile, policyPath, loadOptions);
  const deviceInput = opts.device ? readLaunchDevice(devicePath, 'DEVICE_REQUIRED') : undefined;
  let engineDevice;
  const nativeOnly = policy.version === 2 && !hasAssemblyRequests(mergeAssembly(policy, policy.acmProfiles?.[profile]));
  const nativeInspect = action === 'preview' && ['codex', 'pi', 'claude'].includes(opts.engine) &&
    Object.keys(opts).every(key => ['engine', 'acm-profile'].includes(key));
  if (nativeOnly && (standardEntry || nativeInspect)) {
    engineDevice = hasDevice && (commonPresent || profile !== undefined) ? readLaunchDevice(devicePath, 'DEVICE_REQUIRED') : undefined;
    const configured = engineDevice?.engines?.[opts.engine]?.executable;
    if (!configured || dailyEngine && process.platform !== 'linux') {
      if (standardEntry) {
        if (configured) validateDevice(engineDevice, policy, { platform: process.platform });
        process.exitCode = await runProgram(opts.engine, agentArgv, profile,
          { unmanagedEngine: true, policyPath, policy, device: configured ? engineDevice : undefined });
      } else {
        const variables = launchDeclarations(policy, profile);
        launchKeyHelper(variables, policyPath, devicePath);
        output({ engine: opts.engine, ...(profile && { env: profile }), mode: 'native-launch',
          launchVariables: launchVariableView(variables), executionAllowed: false });
      }
      return;
    }
  }
  if (action === 'registry') {
    output({ registry: policy.registry ?? {}, hooks: policy.hooks ?? {}, tools: policy.tools ?? {}, instructions: policy.instructions ?? {},
      projects: Object.keys(policy.projects ?? {}), roles: policy.roles ?? [],
      ...(policy.version === 2 ? { version: 2, assembly: resolveSelection(policy, undefined, {}).assembly } : {}),
      ...(policy.codexContracts ? { codexContracts: Object.keys(policy.codexContracts) } : {}), acmProfiles: Object.keys(policy.acmProfiles ?? {}) });
    return;
  }
  requireThat(!opts.project || !opts['acm-profile'], '--project 和 --env 不能并用', 'ACM_PROFILE');
  if (opts.expect) requireThat(/^[a-f0-9]{64}$/.test(opts.expect), '--expect 需要预览中的 64 位 SHA-256');
  const staticOnly = opts.simulate || (['resolve', 'preview'].includes(action) && (!opts.engine || !hasDevice && policy.version !== 2));
  requireThat(staticOnly || !opts.alias, '--alias 仅用于静态模拟；本机真实工作区按规范路径匹配');
  requireThat(!opts.codexProfile || (opts.engine === 'codex' && !staticOnly), '引擎 profile 仅用于本机 Codex，不参与静态预览');
  const context = { project: opts.project, acmProfile: opts['acm-profile'], engine: opts.engine, role: opts.role,
    workspace: path.resolve(opts.workspace ?? process.cwd()), codexProfile: opts.codexProfile };
  const variables = launchDeclarations(policy, profile);
  const variableView = variables.length ? { launchVariables: launchVariableView(variables) } : {};
  if (staticOnly) {
    const device = opts.device ? deviceInput : undefined;
    const selection = resolveSelection(policy, device, { ...context, alias: opts.alias ?? null });
    if (selection.codex) selection.codexAssembly = assembleCodex(selection.codex).summary;
    output({ ...selection, ...variableView, simulation: true, authorization: 'not-checked', executionAllowed: false });
    if (selection.issues.length) process.exitCode = 2;
    return;
  }
  requireThat(opts.engine && (hasDevice || policy.version === 2), '装配/运行需要 --engine 和可信设备 TOML', 'DEVICE_REQUIRED');
  const trustDevice = input => policy.version === 2 ? withWorkspaceTrust(input, context) : input;
  const localDevice = deviceInput ?? engineDevice ?? (hasDevice ? readLaunchDevice(devicePath, 'DEVICE_REQUIRED') : undefined);
  const win32Daily = process.platform === 'win32' && process.arch === 'x64' &&
    policy.version === 2 && profile === 'mcbeam' && localDevice?.policyRoot &&
    path.relative(localDevice.policyRoot, path.dirname(resolvedPolicy)) === '' &&
    path.relative(policyPath, resolvedPolicy) !== '' &&
    !process.env.ACM_CONFIG_DIR && !process.env.ACM_DEVICE_FILE && !process.env.XDG_CONFIG_HOME &&
    (standardEntry || (['preview', 'doctor'].includes(action) &&
      Object.keys(opts).every(key => ['engine', 'acm-profile'].includes(key))));
  const scopedDevice = trustDevice(validateDevice(localDevice ?? { version: 1, platform: process.platform }, policy, { platform: process.platform }));
  const device = win32Daily ? withWin32DailyScope(scopedDevice) : scopedDevice;
  const configRoot = path.dirname(resolvedPolicy);
  const configurationSources = [...(commonPresent ? [policyPath] : []), ...(localDevice ? [devicePath] : []), ...profileFiles];
  requireTrustedConfiguration(device, ...configurationSources);
  managedLaunchVariables(variables);
  launchKeyHelper(variables, policyPath, devicePath);
  const ambient = overlayLaunchVariables(process.env, variables);
  const launchEnvironment = env => applyLaunchKeys(env, variables, launchKeyHelper(variables, policyPath, devicePath));
  if (dailyLaunch && policy.version === 2) {
    requireThat(!opts.workspace && !opts.role && !opts.expect && !opts['allow-limited'],
      'The native Pi and Claude entry uses the current directory and accepts --env.', 'LAUNCH_SYNTAX');
  }
  if (dailyPreview && policy.version === 2) {
    const installed = action === 'doctor' ? probeDaily(device, context.engine, ambient) : undefined;
    const { view } = dailyPlan(policy, device, context, ambient, installed?.version);
    if (installed) {
      view.installed = { version: installed.version, compatible: installed.compatible };
      if (!installed.compatible) process.exitCode = 2;
    }
    if (view.issues?.length) process.exitCode = 2;
    return output({ ...view, ...variableView });
  }
  if (win32Daily && dailyEngine && ['preview', 'doctor'].includes(action)) {
    const { view } = windowsDailyPlan(policy, device, context);
    if (action === 'doctor') {
      const { version, compatible } = probeWindowsDaily(device, context.engine, ambient);
      view.installed = { version, compatible };
      if (!compatible) process.exitCode = 2;
    }
    if (view.issues.length) process.exitCode = 2;
    return output({ ...view, ...variableView });
  }
  if (action === 'run') {
    const checkConfiguration = () => {
      const next = readLaunchPolicy(profile, policyPath, loadOptions);
      const nextDevice = fs.lstatSync(devicePath, { throwIfNoEntry: false }) ? readLaunchDevice(devicePath, 'DEVICE_REQUIRED') : undefined;
      requireThat(next.resolvedPolicy === resolvedPolicy && next.commonPresent === commonPresent &&
        JSON.stringify(nextDevice) === JSON.stringify(localDevice),
        '启动前配置根或设备授权已改变', 'CONFIG_DRIFT');
      requireTrustedConfiguration(device, ...configurationSources);
      requireThat(JSON.stringify(next.policy) === JSON.stringify(policy), '启动前公共或命名配置已改变', 'CONFIG_DRIFT');
    };
    if (dailyLaunch && policy.version === 2) {
      process.exitCode = await runDaily(policy, device, context, agentArgv, checkConfiguration, ambient, launchEnvironment);
      return;
    }
    if (win32Daily && dailyEngine && standardEntry) {
      process.exitCode = await runWindowsDaily(policy, device, context, agentArgv, checkConfiguration, ambient, launchEnvironment);
      return;
    }
    process.exitCode = await run(policy, device, context, { auth: opts.auth, native: opts.native, expect: opts.expect, allowLimited: opts['allow-limited'],
      prompt, agentArgv, configRoot, configurationSources, checkConfiguration, ambient, launchEnvironment });
    return;
  }
  if (action === 'doctor') {
    const info = engineView(doctor(policy, device, context, { configRoot, configurationSources, ambient }), opts.engine, variableView);
    output(info);
    if (info.issues.length || info.launchBlocked) process.exitCode = 2;
    return;
  }
  const plan = prepare(policy, device, context, { configRoot, configurationSources, ambient });
  const store = ['apply', 'diff'].includes(action) ? new SessionStore() : null;
  if (action === 'apply') return output(store.apply(plan, { expect: opts.expect }));
  if (action === 'diff') output(compare(opts.against ? store.verify(opts.against) : null, plan.view));
  else output(engineView(plan.view, opts.engine, variableView));
  if (plan.view.issues.length) process.exitCode = 2;
}

try { await main(); } catch (error) {
  // Never echo engine stderr, child environment or raw exceptions containing arbitrary paths/content.
  const safe = error instanceof AcmError ? error : new AcmError('IO', '本机操作失败；检查路径、权限和文件状态');
  console.error(JSON.stringify({ error: { code: safe.code, message: safe.message } }));
  process.exitCode = { PROGRAM_NOT_FOUND: 127, PROGRAM_EXEC: 126 }[safe.code] ?? 2;
}
