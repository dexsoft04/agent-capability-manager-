import { AcmError } from './config.mjs';
import { engineArgs, engineEnvironment, executable } from './adapters.mjs';
import { prepare } from './plan.mjs';
import { nativeLaunchArgs, processExit, runProgram } from './native-launch.mjs';
import { SessionStore } from './store.mjs';
import { launchNativeSession } from './session-assembly.mjs';
import { launchCodexSessionSkills } from './codex-session-skills.mjs';

export function codexProjectionIssue(assembly, selection) {
  if (!assembly) return;
  if (assembly.workflows.some(({ mode, id }) => mode !== 'disabled' && !selection?.workflows?.some(row =>
    row.id === id && row.mode === mode && row.via === 'native-skill' &&
    (row.status === 'native-skill-matched' && row.nativePath || row.status === 'session-addition')))) {
    return 'Codex session-scoped Workflow selection has not been verified.';
  }
  const skills = assembly.skills.filter(({ mode }) => mode !== 'disabled');
  if (!skills.every(({ id, mode }) => selection?.skills?.some(row =>
    row.id === id && row.mode === mode &&
    (row.status === 'native-skill-matched' && row.placement === 'standard-user' || row.status === 'session-addition')))) {
    return 'A selected Skill could not be matched with an eligible native or library source.';
  }
  if (/(?:^|\/)AGENTS\.(?!override\.md$)[^/]+\.md$/.test(assembly.rules?.file ?? '')) {
    return 'Codex session-scoped environment rule projection has not been verified.';
  }
}

export async function run(policy, device, context, { expect, auth = false, prompt, agentArgv, plan, store,
  ambient = process.env, nativeAmbient = ambient, entry,
  launchEnvironment = env => env, beforeLaunch, direct, sessionTarget, callerEnv } = {}) {
  const { engine, workspace: cwd } = context;
  if (direct) return runProgram(direct.program, agentArgv, direct.spec, { ...direct, beforeLaunch });
  if (plan?.managedHooks?.error) throw new AcmError('MANAGED_HOOKS', plan.managedHooks.error);
  if (plan?.managedHooks && agentArgv === undefined) throw new AcmError('MANAGED_HOOKS', 'Use acm -- ENGINE for managed Hook launches.');
  const spec = entry ?? executable(sessionTarget?.device ?? device, engine, ambient,
    { nativeCodex: process.platform === 'win32' && engine === 'codex', probe: false });
  if (sessionTarget) {
    return launchNativeSession(plan, engine, agentArgv, callerEnv, (args, env) =>
      processExit(spec, args, { cwd, env: launchEnvironment(env) }, () => {
        plan.managedHooks?.verify();
        beforeLaunch?.(plan.view.assemblySize);
      }));
  }
  plan ??= prepare(policy, device, context, { ambient: nativeAmbient, inspectNativeSources: false });
  if (plan.native || agentArgv !== undefined) {
    const env = launchEnvironment({ ...ambient, ...plan.native?.envOverrides });
    let native = plan.native;
    if (plan.managedHooks) {
      const withHooks = args => ['--no-daemon', ...plan.managedHooks.args,
        ...(args[0] === '--no-daemon' ? args.slice(1) : args)];
      native = { ...native, args: withHooks(native.args),
        ...(native.unstagedArgs && { unstagedArgs: withHooks(native.unstagedArgs) }) };
    }
    const args = native ? nativeLaunchArgs(native.args, prompt, agentArgv) : agentArgv;
    const options = { cwd, env };
    const banner = () => beforeLaunch?.(plan.view.native?.selection?.assemblySize);
    const verifyHooks = plan.managedHooks?.verify;
    if (native?.skillAdditions?.length) {
      const command = agentArgv ?? (prompt === undefined ? [] : ['--', prompt]);
      return launchCodexSessionSkills(spec, native, args, command, options, processExit, banner, verifyHooks);
    }
    return processExit(spec, args, options, () => {
      verifyHooks?.();
      banner();
    });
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
