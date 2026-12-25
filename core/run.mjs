import { spawn } from 'node:child_process';
import { AcmError, requireThat } from './config.mjs';
import { engineArgs, engineEnvironment, executable } from './adapters.mjs';
import { prepare, requireExecutableOutsideWorkspace, workspaceForSelection } from './plan.mjs';
import { nativeLaunchArgs } from './native.mjs';
import { SessionStore } from './store.mjs';
import { entryInvocation } from './engine-entry.mjs';
import { runProgram } from './program-launch.mjs';
import { launchNativeSession } from './session-assembly.mjs';

export function codexProjectionIssue(assembly, selection) {
  if (!assembly) return;
  if (assembly.workflows.some(({ mode, id }) => mode !== 'disabled' && !selection?.workflows?.some(row =>
    row.id === id && row.mode === mode && row.status === 'native-skill-matched' && row.via === 'native-skill' && row.nativePath))) {
    return 'Codex session-scoped Workflow selection has not been verified.';
  }
  const skills = assembly.skills.filter(({ mode }) => mode !== 'disabled');
  if (!skills.every(({ id, mode }) => selection?.skills?.some(row =>
    row.id === id && row.mode === mode && row.status === 'native-skill-matched' && row.placement === 'standard-user'))) {
    return 'Only an already discovered standard user Skill with matching native invocation policy can be reused.';
  }
  if (/(?:^|\/)AGENTS\.(?!override\.md$)[^/]+\.md$/.test(assembly.rules?.file ?? '')) {
    return 'Codex session-scoped environment rule projection has not been verified.';
  }
}

export function processExit(spec, args, options, beforeLaunch) {
  return new Promise((resolve, reject) => {
    const invocation = entryInvocation(spec, args, options.env);
    if (process.platform === 'win32') {
      // CreateProcessW and SetEnvironmentVariableW impose the Win32 transport limits.
      // https://learn.microsoft.com/windows/win32/api/processthreadsapi/nf-processthreadsapi-createprocessw
      // https://learn.microsoft.com/windows/win32/api/processenv/nf-processenv-setenvironmentvariablew
      const quotedLength = arg => !arg || /[ \t"]/.test(arg)
        ? 2 + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1').length : arg.length;
      requireThat([spec.file, ...invocation.args].reduce((n, arg) => n + quotedLength(arg) + 1, 0) <= 32767 &&
        (!spec.script || invocation.env.ACM_WRAPPER_ARGV.length < 32767),
        'Windows command line exceeds the native launch limit', 'LAUNCH_SYNTAX');
    }
    beforeLaunch?.();
    const child = spawn(spec.file, invocation.args, { ...options, env: invocation.env, shell: false, stdio: 'inherit' });
    const windows = process.platform === 'win32';
    const signals = windows ? ['SIGINT', 'SIGBREAK'] : ['SIGINT', 'SIGTERM'];
    const interrupt = (sig) => { if (!windows && child.exitCode === null && child.signalCode === null) child.kill(sig); };
    const listeners = signals.map((sig) => [sig, () => interrupt(sig)]);
    for (const [sig, listener] of listeners) process.on(sig, listener);
    const cleanup = () => { for (const [sig, listener] of listeners) process.off(sig, listener); };
    child.once('error', () => { cleanup(); reject(new AcmError('ENGINE_EXEC', '无法启动已选引擎')); });
    child.once('close', (code, sig) => { cleanup(); resolve(code ?? (sig === 'SIGINT' ? 130 : 143)); });
  });
}

export async function run(policy, device, context, { expect, auth = false, native = false, allowLimited = false,
  prompt, agentArgv, plan, store, ambient = process.env, nativeAmbient = ambient, entry, configRoot, configurationSources,
  checkConfiguration, launchEnvironment = env => env, beforeLaunch, direct, sessionTarget, callerEnv } = {}) {
  const { engine } = context;
  if (direct) return runProgram(direct.program, agentArgv, direct.spec, { ...direct, beforeLaunch });
  if (sessionTarget) {
    const spec = entry ?? executable(sessionTarget.device, engine, ambient);
    checkConfiguration();
    requireThat(!plan.view.issues.length, plan.view.issues.join(' '), 'SESSION_BINDING_REQUIRED');
    return launchNativeSession(plan, engine, agentArgv, callerEnv, (args, env) => {
      checkConfiguration();
      plan.bindings.verify();
      return processExit(spec, args, { cwd: context.workspace, env: launchEnvironment(env) },
        () => beforeLaunch?.(plan.view.assemblySize));
    });
  }
  const prepareOptions = { ambient: nativeAmbient, configRoot, configurationSources, inspectNativeSources: false,
    entryRoot: Boolean(entry?.root) };
  plan ??= prepare(policy, device, context, prepareOptions);
  requireThat(!plan.view.issues.length, `运行已拒绝：${plan.view.issues.join('；')}`, 'PLAN_BLOCKED');
  const codexAssembly = engine === 'codex' ? plan.view.assembly : undefined;
  const projection = codexProjectionIssue(codexAssembly, plan.view.native?.selection);
  requireThat(!projection || plan.view.native?.assemblyMode === 'best-effort', projection, 'SESSION_PROJECTION_UNVERIFIED');
  if (engine === 'codex') requireThat(!native, '普通 ACM Codex 不使用 --native；先检查旧指令是否已迁移，再用同一项目/角色运行', 'CODEX_MIGRATION');
  else requireThat(Boolean(plan.native) === native, 'Pi 已有环境必须显式传 --native；未登记原生绑定不允许使用 --native', 'NATIVE_OPT_IN');
  requireThat(!plan.native || !auth, '保留式入口沿用调用者原生环境/认证；不要传隔离模式的 --auth', 'NATIVE_AUTH');
  if (expect) requireThat(expect === plan.view.digest, '预览已漂移；请重新预览', 'PREVIEW_DRIFT');
  requireThat(allowLimited || !plan.view.limitations.length, `请先阅读 doctor 中的限制，再显式使用 --allow-limited：${plan.view.limitations.join('；')}`, 'LIMITED');
  requireThat(engine !== 'dsh' || prompt !== undefined, 'dsh 首期仅支持 headless，请在 -- 后提供单个 prompt', 'PROMPT_REQUIRED');
  engineArgs('', engine, plan.view.items, prompt);
  const spec = entry ?? executable(device, engine, ambient, { nativeCodex: process.platform === 'win32' && engine === 'codex' });
  if (agentArgv === undefined || policy.version !== 2) {
    requireExecutableOutsideWorkspace(device, spec.file, ...spec.prefix, ...(spec.sources ?? []));
  }
  const verifiedPlan = prepare(policy, device, context, prepareOptions);
  store ??= new SessionStore();
  const session = store.apply(verifiedPlan, { expect: plan.view.digest });
  let unlock;
  try {
    unlock = store.lock(session.id);
    store.verify(session.id);
    checkConfiguration?.();
    const cwd = workspaceForSelection(device, context, policy);
    requireThat(cwd === plan.view.workspace, '启动前工作区改变', 'DISCOVERY_DRIFT');
    if (verifiedPlan.native) {
      const final = prepare(policy, device, context, prepareOptions);
      requireThat(!final.view.issues.length && final.view.digest === plan.view.digest,
        '启动前原生计划或发现源已改变；未运行引擎', 'DISCOVERY_DRIFT');
      const env = launchEnvironment({ ...ambient, ...final.native.envOverrides });
      return await processExit(spec, nativeLaunchArgs(session.directory, final, prompt, agentArgv), { cwd, env },
        () => beforeLaunch?.(final.view.native.selection?.assemblySize));
    }
    const args = [...engineArgs(session.directory, engine, plan.view.items, prompt), ...(agentArgv ?? [])];
    return await processExit(spec, args, { cwd, env: launchEnvironment(engineEnvironment(session.directory, engine, { ambient, auth })) }, beforeLaunch);
  } finally {
    if (unlock) {
      unlock();
      try { store.rollback(session.id); } catch { throw new AcmError('SESSION_RETAINED', `会话有漂移或无法清理，已保留会话 ${session.id}；不要覆盖原件`); }
    }
  }
}
