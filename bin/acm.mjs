#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { AcmError, codexProfileOption, defaultDevicePath, defaultPolicyPath, engines, isCodexProfile, isId, loadPolicy, readUserConfig, requireThat, resolveSelection, validateDevice } from '../core/config.mjs';
import { compare, doctor, linkSkill, prepare, requireTrustedConfiguration, skillDestination, verifyPolicyRoot } from '../core/plan.mjs';
import { distribute } from '../core/distribution.mjs';
import { run } from '../core/run.mjs';
import { SessionStore } from '../core/store.mjs';
import { assembleCodex } from '../core/codex-assembly.mjs';

const usage = `Agent Capability Manager
  acm [--profile NAME] -- AGENT [原生参数...]
  acm [--policy FILE.toml] [--device FILE.toml] [--workspace DIR] [--profile NAME] -- codex [-p NATIVE_PROFILE]

  acm pack --source ASSET_DIR --output FILE.zip
  acm install --source DIR_OR_ZIP_OR_HTTPS [--expect SHA256] [--npx FILE] [--dry-run]
  acm update [--source DIR_OR_ZIP_OR_HTTPS] [--expect SHA256] [--npx FILE] [--dry-run]
  HTTPS downloads require --expect SHA256.
  acm registry [--policy FILE.toml]
  acm resolve|preview [--policy FILE.toml] [--acm-profile ID] [--engine ID] [--workspace DIR]
  acm doctor|diff|apply|run [--policy FILE.toml] [--device FILE.toml] [--acm-profile ID] --engine ID [--workspace DIR]
  旧作用域/迁移策略使用 --project ID（不与 --acm-profile 并用）
  acm diff [selection flags] [--against SESSION]
  acm apply [selection flags] [--expect SHA256]
  acm run [selection flags] [--expect SHA256] [--native | --auth] [--allow-limited] [-- 'single prompt']
  acm rollback --session SESSION
  acm link-skill --kind personal|third-party --id ID [--device FILE.toml]
  acm asset-path --kind personal|third-party --id ID [--device FILE.toml]

ACM 默认加载 ~/.agents/acm/config.toml；--policy 或 ACM_CONFIG_DIR 可覆盖。
--acm-profile NAME 才加载同根 profiles/NAME.toml。设备位置见 docs/configuration.md。
没有引擎或 device.toml 时 resolve/preview 仅预览配置，不核对授权、不生成启动计划。
启动语法在首个 -- 后接引擎及其原生 argv；Codex -p/--profile 在该边界之后属于 Codex。
保留原生设置；可能变更信任、运行范围或加载器的参数会拒绝。选择仅影响新启动。
管理命令的 --acm-profile 选择 ACM Profile，-p 选择原生 Codex Profile。
--native 只用于已登记的 Pi 试点；Codex 沿用调用者认证，不传 --auth。
输出为 JSON（run 转交引擎终端输入/输出）。--simulate 只解析策略，不访问工作区或资产。
`;
const contextFlags = ['policy', 'device', 'project', 'acm-profile', 'engine', 'workspace', 'role'];
const flags = Object.freeze({ registry: ['policy'], resolve: [...contextFlags, 'simulate', 'alias'], doctor: contextFlags, preview: contextFlags,
  diff: [...contextFlags, 'against'], apply: [...contextFlags, 'expect'], run: [...contextFlags, 'expect', 'auth', 'native', 'allow-limited'], rollback: ['session'],
  pack: ['source', 'output'], install: ['source', 'expect', 'npx', 'dry-run'], update: ['source', 'expect', 'npx', 'dry-run'],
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
function parseEntry(args) {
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
async function main() {
  requireThat(Number(process.versions.node.split('.')[0]) >= 22, '需要 Node.js 22 或更新版本');
  const { action, opts, prompt, agentArgv } = parseEntry(process.argv.slice(2));
  if (action === 'help') return console.log(usage.trimEnd());
  if (['install', 'update', 'pack'].includes(action)) return output(await distribute(action, opts));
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
