import { AcmError } from './config.mjs';
import { engineArgs, engineEnvironment, executable } from './adapters.mjs';
import { prepare } from './plan.mjs';
import { nativeLaunchArgs, processExit, runProgram } from './native-launch.mjs';
import { SessionStore } from './store.mjs';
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

export async function run(policy, device, context, { expect, auth = false, prompt, agentArgv, plan, store,
  ambient = process.env, nativeAmbient = ambient, entry, configRoot, configurationSources,
  launchEnvironment = env => env, beforeLaunch, direct, sessionTarget, callerEnv } = {}) {
  const { engine, workspace: cwd } = context;
  if (direct) return runProgram(direct.program, agentArgv, direct.spec, { ...direct, beforeLaunch });
  const spec = entry ?? executable(sessionTarget?.device ?? device, engine, ambient,
    { nativeCodex: process.platform === 'win32' && engine === 'codex', probe: false });
  if (sessionTarget) {
    return launchNativeSession(plan, engine, agentArgv, callerEnv, (args, env) =>
      processExit(spec, args, { cwd, env: launchEnvironment(env) }, () => beforeLaunch?.(plan.view.assemblySize)));
  }
  plan ??= prepare(policy, device, context, { ambient: nativeAmbient, configRoot, configurationSources,
    inspectNativeSources: false, entryRoot: Boolean(entry?.root) });
  if (plan.native || agentArgv !== undefined) {
    const env = launchEnvironment({ ...ambient, ...plan.native?.envOverrides });
    const args = plan.native ? nativeLaunchArgs(plan, prompt, agentArgv) : agentArgv;
    return processExit(spec, args, { cwd, env },
      () => beforeLaunch?.(plan.view.native?.selection?.assemblySize));
  }
  store ??= new SessionStore();
  const session = store.apply(plan, { expect });
  let unlock;
  try {
    unlock = store.lock(session.id);
    const args = engineArgs(session.directory, engine, plan.view.items, prompt);
    return await processExit(spec, args, { cwd, env: launchEnvironment(engineEnvironment(session.directory, engine, { ambient, auth })) }, beforeLaunch);
  } finally {
    if (unlock) {
      unlock();
      try { store.rollback(session.id); } catch { throw new AcmError('SESSION_RETAINED', `Session could not be removed: ${session.id}`); }
    }
  }
}
