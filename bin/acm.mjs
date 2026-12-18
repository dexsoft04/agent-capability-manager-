#!/usr/bin/env node
import path from 'node:path';
import { AcmError, readConfig, requireThat, resolveSelection, validatePolicy } from '../core/config.mjs';
import { compare, doctor, prepare } from '../core/plan.mjs';
import { run } from '../core/run.mjs';
import { SessionStore } from '../core/store.mjs';

const usage = `Agent Capability Manager
  acm registry --policy FILE
  acm resolve --policy FILE --device FILE --project ID --bot ID --engine ID [--workspace DIR] [--simulate]
  acm preview|doctor|diff|apply|run --policy FILE --device FILE --project ID --bot ID --engine ID [--workspace DIR]
  acm diff [selection flags] [--against SESSION]
  acm apply [selection flags] [--expect SHA256]
  acm run [selection flags] [--expect SHA256] [--native | --auth] [--allow-limited] [-- 'single prompt']
  acm rollback --session SESSION

输出为 JSON（run 转交引擎终端输入/输出）。--simulate 只解析策略，不访问工作区或资产。
`;
const contextFlags = ['policy', 'device', 'project', 'bot', 'engine', 'workspace', 'role'];
const flags = Object.freeze({ registry: ['policy'], resolve: [...contextFlags, 'simulate', 'alias'], doctor: contextFlags, preview: contextFlags,
  diff: [...contextFlags, 'against'], apply: [...contextFlags, 'expect'], run: [...contextFlags, 'expect', 'auth', 'native', 'allow-limited'], rollback: ['session'] });
const booleans = new Set(['simulate', 'auth', 'native', 'allow-limited']);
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
    const key = token.slice(2);
    requireThat(token.startsWith('--') && flags[action].includes(key) && !Object.hasOwn(opts, key), '不支持或重复的命令参数');
    if (booleans.has(key)) opts[key] = true;
    else {
      requireThat(args.length && !args[0].startsWith('--') && args[0].length > 0, `--${key} 缺少参数`);
      opts[key] = args.shift();
    }
  }
  return { action, opts, prompt };
}
const output = (data) => console.log(JSON.stringify(data, null, 2));
async function main() {
  requireThat(Number(process.versions.node.split('.')[0]) >= 22, '需要 Node.js 22 或更新版本');
  const { action, opts, prompt } = parse(process.argv.slice(2));
  if (action === 'help') return console.log(usage.trimEnd());
  if (action === 'rollback') return output(new SessionStore().rollback(opts.session));
  requireThat(opts.policy, '需要 --policy');
  const policy = validatePolicy(readConfig(path.resolve(opts.policy), 'policy'));
  if (action === 'registry') return output({ registry: policy.registry, hooks: policy.hooks ?? {}, instructions: policy.instructions ?? {},
    projects: Object.keys(policy.projects), bots: Object.keys(policy.bots ?? {}), roles: policy.roles ?? [] });
  requireThat(opts.device && opts.project && opts.bot && opts.engine, '需要 --device、--project、--bot、--engine');
  if (opts.expect) requireThat(/^[a-f0-9]{64}$/.test(opts.expect), '--expect 需要预览中的 64 位 SHA-256');
  const device = readConfig(path.resolve(opts.device), 'device');
  requireThat(opts.simulate || !opts.alias, '--alias 仅用于模拟；本机真实工作区按规范路径匹配');
  const context = { project: opts.project, bot: opts.bot, engine: opts.engine, role: opts.role ?? 'default', workspace: path.resolve(opts.workspace ?? process.cwd()) };
  if (opts.simulate) {
    const selection = resolveSelection(policy, device, { ...context, alias: opts.alias ?? null });
    output({ ...selection, simulation: true });
    if (selection.issues.length) process.exitCode = 2;
    return;
  }
  if (action === 'run') {
    process.exitCode = await run(policy, device, context, { auth: opts.auth, native: opts.native, expect: opts.expect, allowLimited: opts['allow-limited'], prompt });
    return;
  }
  if (action === 'doctor') {
    const info = doctor(policy, device, context);
    output(info);
    if (info.issues.length) process.exitCode = 2;
    return;
  }
  const plan = prepare(policy, device, context);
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