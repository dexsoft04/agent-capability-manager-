#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { AcmError, defaultDevicePath, defaultPolicyPath, engines, isId, loadPolicy, readUserConfig, requireThat, resolveSelection, validateDevice } from '../core/config.mjs';
import { codexProfileOption, isCodexProfile } from '../core/adapters.mjs';
import { compare, doctor, linkSkill, prepare, requireTrustedConfiguration, skillDestination, verifyPolicyRoot } from '../core/plan.mjs';
import { distribute } from '../core/distribution.mjs';
import { deviceAssets } from '../core/device-assets.mjs';
import { run } from '../core/run.mjs';
import { SessionStore } from '../core/store.mjs';
import { assembleCodex } from '../core/codex-assembly.mjs';

const usage = `Agent Capability Manager

启动
  acm -- codex
  acm --profile NAME -- codex [-p NATIVE_PROFILE]

浏览能力
  acm list [--source LOCAL_DIR] [--long | --json]
  acm desc NAME [--source LOCAL_DIR] [--json]

  先运行 acm list，再用返回的名称查看详情，例如 acm desc notebook。
  describe 是 desc 的兼容别名。

安装或更新本机库存
  acm preview --device-sync [--profile NAME] [--source LOCAL_DIR]
  acm apply [--profile NAME] [--source LOCAL_DIR]

定向移除本机部署
  acm remove NAME [--dry-run]

设备同步只写 ACM 自有库存。会话预览使用 acm preview --engine codex。
设备库存中的 Skill 和 Workflow 仍需独立核对原生会话装配。
旧命令及其参数见 docs/configuration.md。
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
    const key = token.slice(2);
    requireThat(!/^--bot(?:=|$)/.test(token), '不再接受 --bot；请审阅旧 Bot 覆盖/限制后改选 --acm-profile 或 --project。见 docs/configuration.md', 'BOT_MIGRATION');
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
  if (action === 'preview') args = args.filter(arg => arg !== '--device-sync');
  const allowed = {
    list: ['source', 'long', 'json'], describe: ['source', 'json'], preview: ['source', 'profile'],
    apply: ['source', 'profile'], remove: ['dry-run'],
  }[action];
  const opts = {};
  if (action === 'describe' || action === 'remove') {
    requireThat(isId(args[0]), `${action} 需要有效 Profile 名称`);
    opts.name = args.shift();
  }
  while (args.length) {
    const token = args.shift();
    const key = token.slice(2);
    requireThat(token.startsWith('--') && allowed.includes(key) && !Object.hasOwn(opts, key),
      '设备同步不接受旧会话选择参数或重复选项');
    if (key === 'dry-run') opts.dryRun = true;
    else if (key === 'json' || key === 'long') opts[key] = true;
    else {
      requireThat(args.length && args[0] && !args[0].startsWith('-'), `--${key} 缺少参数`);
      opts[key] = args.shift();
    }
  }
  requireThat(!(opts.json && opts.long), '--long and --json cannot be used together');
  return { action, opts, deviceAction: true };
}

function parseEntry(args) {
  const [action, ...rest] = args;
  if (['list', 'desc', 'describe', 'remove'].includes(action) ||
      (action === 'preview' && rest.includes('--device-sync')) ||
      (action === 'apply' && (!rest.length || rest.includes('--profile') || rest.includes('--source')))) {
    requireThat(rest.filter(token => token === '--device-sync').length <= 1, '--device-sync 不能重复');
    return parseDeviceEntry(args);
  }
  if (!args.length || Object.hasOwn(flags, args[0]) || ['help', '--help', '-h'].includes(args[0])) return parse(args);
  const boundary = args.indexOf('--');
  const engine = args[boundary + 1];
  requireThat(boundary >= 0 && engines.includes(engine), '启动语法需要独立 -- 及受支持的 AGENT，如 acm -- codex', 'LAUNCH_SYNTAX');
  const prefix = args.slice(0, boundary), normalized = [];
  const options = new Set(['--policy', '--device', '--workspace', '--profile', '--project', '--role', '--expect', '--auth', '--native', '--allow-limited']);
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
const capabilityLabels = {
  rules: 'Rules', instructions: 'Instructions', skills: 'Skills', workflows: 'Workflows',
  subagents: 'Roles', mcp: 'MCP', hooks: 'Hooks',
};

function table(headers, rows) {
  const values = [headers, ...rows];
  const widths = headers.map((_, index) => Math.max(...values.map(row => row[index]?.length ?? 0)));
  return values.map(row => headers.map((_, index) => (row[index] ?? '').padEnd(widths[index])).join('  ').trimEnd());
}

function outputDevice(action, opts) {
  const result = deviceAssets(action, opts);
  if (opts.json) return output(result);
  if (action === 'list') {
    const profiles = result.profiles.filter(row => !row.issue);
    if (opts.long && profiles.length) {
      console.log(table(['NAME', 'DESCRIPTION'], profiles.map(({ name, description }) => [name, description])).join('\n'));
    } else for (const { name } of profiles) console.log(name);
    return;
  }
  if (action !== 'describe') return output(result);

  const lines = [`Name: ${result.name}`];
  if (result.description) lines.push(`Description: ${result.description}`);
  for (const [kind, entries] of Object.entries(result.entries)) {
    const headers = ['NAME', 'SOURCE'];
    if (entries.some(({ mode }) => mode)) headers.push('MODE');
    const rows = entries.map(({ id, file, mode, source }) => [id ?? file, source, mode]);
    if (kind === 'hooks' && result.requireNativeHooks.value) {
      rows.push(['Require native Hooks', result.requireNativeHooks.sources.join(', ')]);
    }
    if (rows.length) lines.push('', capabilityLabels[kind] + ':', ...table(headers, rows).map(row => '  ' + row));
  }
  if (lines.length === (result.description ? 2 : 1)) lines.push('No capability declarations.');
  console.log(lines.join('\n'));
}

async function main() {
  requireThat(Number(process.versions.node.split('.')[0]) >= 22, '需要 Node.js 22 或更新版本');
  const { action, opts, prompt, agentArgv, deviceAction } = parseEntry(process.argv.slice(2));
  if (action === 'help') return console.log(usage.trimEnd());
  if (deviceAction) return outputDevice(action, opts);
  if (['install', 'update'].includes(action)) return output(distribute(action, opts));
  if (action === 'rollback') return output(new SessionStore().rollback(opts.session));
  const policyPath = opts.policy ? path.resolve(opts.policy) : defaultPolicyPath();
  const devicePath = opts.device ? path.resolve(opts.device) : defaultDevicePath(policyPath, { explicit: Boolean(opts.policy) });
  const hasDevice = Boolean(fs.lstatSync(devicePath, { throwIfNoEntry: false }));
  if (action === 'asset-path' || action === 'link-skill') {
    requireThat(isId(opts.id), '技能 ID 需要安全的目录名');
    const device = readUserConfig(devicePath, 'device');
    requireThat(device?.version === 1 && device.platform === process.platform, '设备 TOML 版本或平台无效');
    requireTrustedConfiguration(device, devicePath);
    return output((action === 'asset-path' ? skillDestination : linkSkill)(device, opts.kind, opts.id));
  }
  const linked = fs.realpathSync(path.dirname(policyPath)) !== path.dirname(policyPath);
  const deviceInput = (linked && hasDevice) || opts.device ? readUserConfig(devicePath, 'device') : undefined;
  const resolvedPolicy = verifyPolicyRoot(policyPath, devicePath, deviceInput);
  const loadOptions = { profile: opts['acm-profile'], allProfiles: action === 'registry' };
  const { policy, profileFiles } = loadPolicy(resolvedPolicy, loadOptions);
  if (linked) requireTrustedConfiguration(deviceInput, ...profileFiles);
  if (action === 'registry') return output({ registry: policy.registry ?? {}, hooks: policy.hooks ?? {}, tools: policy.tools ?? {}, instructions: policy.instructions ?? {},
    projects: Object.keys(policy.projects ?? {}), roles: policy.roles ?? [],
    ...(policy.version === 2 ? { version: 2, assembly: resolveSelection(policy, undefined, {}).assembly } : {}),
    ...(policy.codexContracts ? { codexContracts: Object.keys(policy.codexContracts) } : {}), acmProfiles: Object.keys(policy.acmProfiles ?? {}) });
  requireThat(!opts.project || !opts['acm-profile'], '--project 和 --acm-profile 不能并用', 'ACM_PROFILE');
  if (opts.expect) requireThat(/^[a-f0-9]{64}$/.test(opts.expect), '--expect 需要预览中的 64 位 SHA-256');
  const staticOnly = opts.simulate || (['resolve', 'preview'].includes(action) && (!hasDevice || !opts.engine));
  requireThat(staticOnly || !opts.alias, '--alias 仅用于静态模拟；本机真实工作区按规范路径匹配');
  requireThat(!opts.codexProfile || (opts.engine === 'codex' && !staticOnly), '引擎 profile 仅用于本机 Codex，不参与静态预览');
  const context = { project: opts.project, acmProfile: opts['acm-profile'], engine: opts.engine, role: opts.role,
    workspace: path.resolve(opts.workspace ?? process.cwd()), codexProfile: opts.codexProfile };
  if (staticOnly) {
    const device = opts.device ? deviceInput : undefined;
    const selection = resolveSelection(policy, device, { ...context, alias: opts.alias ?? null });
    if (selection.codex) selection.codexAssembly = assembleCodex(selection.codex).summary;
    output({ ...selection, simulation: true, authorization: 'not-checked', executionAllowed: false });
    if (selection.issues.length) process.exitCode = 2;
    return;
  }
  requireThat(hasDevice && opts.engine, '装配/运行需要 --engine 和可信设备 TOML 的工作区授权', 'DEVICE_REQUIRED');
  const device = validateDevice(deviceInput ?? readUserConfig(devicePath, 'device'), policy, { platform: process.platform });
  requireTrustedConfiguration(device, policyPath, devicePath, ...profileFiles);
  const configRoot = path.dirname(resolvedPolicy);
  if (action === 'run') {
    const checkConfiguration = () => {
      const nextDevice = readUserConfig(devicePath, 'device');
      const nextPath = verifyPolicyRoot(policyPath, devicePath, nextDevice);
      requireThat(nextPath === resolvedPolicy && JSON.stringify(nextDevice) === JSON.stringify(device),
        '启动前配置根或设备授权已改变', 'CONFIG_DRIFT');
      const next = loadPolicy(nextPath, loadOptions);
      requireTrustedConfiguration(nextDevice, policyPath, devicePath, ...next.profileFiles);
      requireThat(JSON.stringify(next.policy) === JSON.stringify(policy), '启动前公共或命名配置已改变', 'CONFIG_DRIFT');
    };
    process.exitCode = await run(policy, device, context, { auth: opts.auth, native: opts.native, expect: opts.expect, allowLimited: opts['allow-limited'],
      prompt, agentArgv, configRoot, checkConfiguration });
    return;
  }
  if (action === 'doctor') {
    const info = doctor(policy, device, context, { configRoot });
    output(info);
    if (info.issues.length) process.exitCode = 2;
    return;
  }
  const plan = prepare(policy, device, context, { configRoot });
  const store = ['apply', 'diff'].includes(action) ? new SessionStore() : null;
  if (action === 'apply') return output(store.apply(plan, { expect: opts.expect }));
  if (action === 'diff') output(compare(opts.against ? store.verify(opts.against) : null, plan.view));
  else output(plan.view);
  if (plan.view.issues.length) process.exitCode = 2;
}

try { await main(); } catch (error) {
  // Never echo engine stderr, child environment or raw exceptions containing arbitrary paths/content.
  const safe = error instanceof AcmError ? error : new AcmError('IO', '本机操作失败；检查路径、权限和文件状态');
  console.error(JSON.stringify({ error: { code: safe.code, message: safe.message } }));
  process.exitCode = 2;
}
