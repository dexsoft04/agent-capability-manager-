import { spawn } from 'node:child_process';
import { AcmError, requireThat } from './config.mjs';
import { contamination, engineArgs, engineEnvironment, inspectAgentArgs, probeVersion } from './adapters.mjs';
import { prepare, requireExecutableOutsideWorkspace, workspaceForSelection } from './plan.mjs';
import { nativeLaunchArgs } from './native.mjs';
import { SessionStore } from './store.mjs';
import { verifyWin32CodexCatalog } from './codex-win32-catalog.mjs';
import { verifyCodexAppServer } from './codex-app-server.mjs';

export function codexProjectionIssue(assembly, selection, version) {
  if (!assembly) return;
  const windows = process.platform === 'win32' && process.arch === 'x64' && (!version || version === '0.180.0');
  if (assembly.workflows.some(({ mode, id }) => mode !== 'disabled' && !(windows && selection?.workflows?.some(row =>
    row.id === id && row.mode === mode && row.status === 'native-skill-matched' && row.via === 'native-skill' && row.nativePath)))) {
    return 'Codex session-scoped Workflow selection has not been verified.';
  }
  const skills = assembly.skills.filter(({ mode }) => mode !== 'disabled');
  if (!skills.every(({ id, mode }) => selection?.skills?.some(row =>
    row.id === id && row.mode === mode && row.status === 'native-skill-matched' && row.placement === 'standard-user'))) {
    return 'Only an already discovered standard user Skill with matching native invocation policy can be reused.';
  }
  const linux = process.platform === 'linux' && (!version || ['0.179.0', '0.180.0'].includes(version));
  if (skills.length && !linux && !(windows && skills.every(({ id }) =>
    selection?.skills?.some(row => row.id === id && row.nativePath)))) {
    return 'Native Skill reuse requires a verified engine version and discovery contract for this platform.';
  }
  if (/(?:^|\/)AGENTS\.(?!override\.md$)[^/]+\.md$/.test(assembly.rules?.file ?? '')) {
    return 'Codex session-scoped environment rule projection has not been verified.';
  }
}

export function processExit(spec, args, options, beforeLaunch) {
  return new Promise((resolve, reject) => {
    if (process.platform === 'win32') {
      // CreateProcessW counts UTF-16 code units including quoting and the terminating NUL.
      const quotedLength = arg => !arg || /[ \t"]/.test(arg)
        ? 2 + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1').length : arg.length;
      requireThat([spec.file, ...spec.prefix, ...args].reduce((n, arg) => n + quotedLength(arg) + 1, 0) <= 32767,
        'Windows command line exceeds the native launch limit', 'ENGINE_ARGS');
    }
    beforeLaunch?.();
    const child = spawn(spec.file, [...spec.prefix, ...args], { ...options, shell: false, stdio: 'inherit' });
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

export async function run(policy, device, context, { expect, auth = false, native = false, allowLimited = false, prompt, agentArgv, store = new SessionStore(), ambient = process.env, configRoot, configurationSources, checkConfiguration, launchEnvironment = env => env, beforeLaunch } = {}) {
  const { engine } = context;
  let nativeOptions;
  if (agentArgv !== undefined) {
    requireThat(prompt === undefined, '原生 argv 与管理命令的单提示模式不能并用', 'ENGINE_ARGS');
    nativeOptions = inspectAgentArgs(context, agentArgv);
    context = nativeOptions.context;
    agentArgv = nativeOptions.argv;
    prompt = nativeOptions.prompt;
  }
  const prepareOptions = { ambient, configRoot, configurationSources };
  const plan = prepare(policy, device, context, prepareOptions);
  requireThat(!plan.view.issues.length, `运行已拒绝：${plan.view.issues.join('；')}`, 'PLAN_BLOCKED');
  const codexAssembly = engine === 'codex' ? plan.view.assembly : undefined;
  const projection = codexProjectionIssue(codexAssembly, plan.view.native?.selection);
  requireThat(!projection, projection, 'SESSION_PROJECTION_UNVERIFIED');
  if (engine === 'codex') requireThat(!native, '普通 ACM Codex 不使用 --native；先检查旧指令是否已迁移，再用同一项目/角色运行', 'CODEX_MIGRATION');
  else requireThat(Boolean(plan.native) === native, 'Pi 已有环境必须显式传 --native；未登记原生绑定不允许使用 --native', 'NATIVE_OPT_IN');
  requireThat(!plan.native || !auth, '保留式入口沿用调用者原生环境/认证；不要传隔离模式的 --auth', 'NATIVE_AUTH');
  if (expect) requireThat(expect === plan.view.digest, '预览已漂移；请重新预览', 'PREVIEW_DRIFT');
  requireThat(allowLimited || !plan.view.limitations.length, `请先阅读 doctor 中的限制，再显式使用 --allow-limited：${plan.view.limitations.join('；')}`, 'LIMITED');
  requireThat(engine !== 'dsh' || prompt !== undefined, 'dsh 首期仅支持 headless，请在 -- 后提供单个 prompt', 'PROMPT_REQUIRED');
  engineArgs('', engine, plan.view.items, prompt); // Validate before executing even --version.
  const spec = probeVersion(device, engine, { ambient, nativeCodex: process.platform === 'win32' && engine === 'codex',
    check: (...files) => requireExecutableOutsideWorkspace(device, ...files) });
  requireThat(spec.compatible, `引擎版本 ${spec.version} 未验证（预期 ${spec.expected}）`, 'ENGINE_VERSION');
  verifyCodexAppServer(nativeOptions, plan.view, spec.version);
  const verifiedProjection = codexProjectionIssue(codexAssembly, plan.view.native?.selection, spec.version);
  requireThat(!verifiedProjection, verifiedProjection, 'SESSION_PROJECTION_UNVERIFIED');
  const verifiedPlan = prepare(policy, device, context, prepareOptions);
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
      if (engine === 'codex' && process.platform === 'win32' && spec.version === '0.180.0') {
        await verifyWin32CodexCatalog(spec, final, nativeLaunchArgs(session.directory, final), ambient);
        checkConfiguration?.();
        requireThat(prepare(policy, device, context, prepareOptions).view.digest === final.view.digest,
          'The native Codex plan changed during catalog verification.', 'DISCOVERY_DRIFT');
      }
      const env = launchEnvironment({ ...ambient, ...final.native.envOverrides });
      verifyCodexAppServer(nativeOptions, final.view, spec.version);
      return await processExit(spec, nativeLaunchArgs(session.directory, final, prompt, agentArgv), { cwd, env }, beforeLaunch);
    }
    requireThat(!contamination(engine, cwd, ambient).some((p) => p.blocked),
      '启动前发现额外发现源', 'DISCOVERY_DRIFT');
    const args = engineArgs(session.directory, engine, plan.view.items, prompt);
    return await processExit(spec, args, { cwd, env: launchEnvironment(engineEnvironment(session.directory, engine, { ambient, auth })) }, beforeLaunch);
  } finally {
    if (unlock) {
      unlock();
      try { store.rollback(session.id); } catch { throw new AcmError('SESSION_RETAINED', `会话有漂移或无法清理，已保留会话 ${session.id}；不要覆盖原件`); }
    }
  }
}
