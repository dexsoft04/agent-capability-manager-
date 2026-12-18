import { spawn } from 'node:child_process';
import { AcmError, requireThat } from './config.mjs';
import { contamination, engineArgs, engineEnvironment, probeVersion } from './adapters.mjs';
import { bindWorkspace, prepare } from './plan.mjs';
import { SessionStore } from './store.mjs';

function processExit(spec, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(spec.file, [...spec.prefix, ...args], { ...options, shell: false, stdio: 'inherit' });
    const signals = ['SIGINT', 'SIGTERM'];
    const interrupt = (sig) => { if (child.exitCode === null && child.signalCode === null) child.kill(sig); };
    const listeners = signals.map((sig) => [sig, () => interrupt(sig)]);
    for (const [sig, listener] of listeners) process.on(sig, listener);
    const cleanup = () => { for (const [sig, listener] of listeners) process.off(sig, listener); };
    child.once('error', () => { cleanup(); reject(new AcmError('ENGINE_EXEC', '无法启动已选引擎')); });
    child.once('close', (code, sig) => { cleanup(); resolve(code ?? (sig === 'SIGINT' ? 130 : 143)); });
  });
}

export async function run(policy, device, context, { expect, auth = false, allowLimited = false, prompt, store = new SessionStore(), ambient = process.env } = {}) {
  const { engine, project } = context;
  const plan = prepare(policy, device, context, { ambient });
  requireThat(!plan.view.issues.length, `运行已拒绝：${plan.view.issues.join('；')}`, 'PLAN_BLOCKED');
  if (expect) requireThat(expect === plan.view.digest, '预览已漂移；请重新预览', 'PREVIEW_DRIFT');
  requireThat(allowLimited || !plan.view.limitations.length, `请先阅读 doctor 中的限制，再显式使用 --allow-limited：${plan.view.limitations.join('；')}`, 'LIMITED');
  requireThat(engine !== 'dsh' || prompt !== undefined, 'dsh 首期仅支持 headless，请在 -- 后提供单个 prompt', 'PROMPT_REQUIRED');
  engineArgs('', engine, plan.view.items, prompt); // Validate before executing even --version.
  const spec = probeVersion(device, engine, { ambient });
  requireThat(spec.compatible, `引擎版本 ${spec.version} 未验证（预期 ${spec.expected}）`, 'ENGINE_VERSION');
  const verifiedPlan = prepare(policy, device, context, { ambient });
  const session = store.apply(verifiedPlan, { expect: plan.view.digest });
  let unlock;
  try {
    unlock = store.lock(session.id);
    store.verify(session.id);
    const cwd = bindWorkspace(device, project, context.workspace);
    requireThat(cwd === plan.view.workspace && !contamination(engine, cwd, ambient).some((p) => p.blocked),
      '启动前再次检查时发现工作区改变或存在额外发现源', 'DISCOVERY_DRIFT');
    const args = engineArgs(session.directory, engine, plan.view.items, prompt);
    return await processExit(spec, args, { cwd, env: engineEnvironment(session.directory, engine, { ambient, auth }) });
  } finally {
    if (unlock) {
      unlock();
      try { store.rollback(session.id); } catch { throw new AcmError('SESSION_RETAINED', `会话有漂移或无法清理，已保留会话 ${session.id}；不要覆盖原件`); }
    }
  }
}