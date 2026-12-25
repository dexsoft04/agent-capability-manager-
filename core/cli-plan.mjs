import fs from 'node:fs';
import path from 'node:path';
import { defaultDevicePath, defaultPolicyPath, requireThat, resolveSelection, validateDevice } from './config.mjs';
import { contamination, executable } from './adapters.mjs';
import { compare, doctor, prepare, requireTrustedConfiguration, withWorkspaceTrust } from './plan.mjs';
import { run } from './run.mjs';
import { managedPiDevice, prepareNativeSession, probeNativeSession } from './session-assembly.mjs';
import { SessionStore } from './store.mjs';
import { assembleCodex } from './codex-assembly.mjs';
import { hasAssemblyRequests, mergeAssemblyLayers, selectedEnvLayers } from './assembly.mjs';
import { applyLaunchKeys, launchDeclarations, launchKeyHelper, launchVariableView, managedLaunchVariables,
  overlayLaunchVariables, programEntry, readLaunchDevice, readLaunchPolicy } from './program-launch.mjs';
import { printPreview } from './cli-preview.mjs';
import { engineView, outputJson, printOperation, printRegistry } from './cli-report.mjs';
import { launchPathRedactor, projectLaunchSelection } from './project-env.mjs';
import { describeNativeArgs, launchBanner } from './launch-output.mjs';
import { engineEntry } from './engine-entry.mjs';

function prepareCommand(action, { opts: { skills, mcp, hooks, ...opts }, prompt, previewArgv, agentArgv,
  program, entry: parsedEntry }, io) {
  const inspecting = ['preview', 'doctor'].includes(action);
  const nativeLaunch = agentArgv !== undefined;
  const useProjectEnv = nativeLaunch || (inspecting && !opts.project);
  const requestedEnvs = typeof opts.env === 'string' ? [opts.env] : opts.env;
  const projectEnv = useProjectEnv ? projectLaunchSelection(requestedEnvs) : undefined;
  const names = projectEnv?.names ?? (Array.isArray(opts.env) ? opts.env : opts.env === undefined ? [] : [opts.env]);
  const profile = names.at(-1);
  const dotenv = projectEnv?.launchVariables ?? [];
  const entryName = parsedEntry?.program ?? opts.entry;
  const possibleEntry = entryName ?? (nativeLaunch && !opts.engine ? program : undefined);
  const policyPath = opts.policy ? path.resolve(opts.policy) : defaultPolicyPath();
  const resolveEntry = ambient => {
    if (!possibleEntry) return;
    const entry = engineEntry(possibleEntry, ambient);
    if (entryName) requireThat(entry && (!opts.engine || entry.engine === opts.engine), opts.entry
      ? 'The selected entry could not be verified as this engine.'
      : 'The native wrapper could not be verified in the launch environment.', 'ENGINE_ENTRY');
    return entry;
  };
  const devicePath = opts.device ? path.resolve(opts.device) : defaultDevicePath(policyPath, { explicit: Boolean(opts.policy) });
  const hasDevice = Boolean(fs.lstatSync(devicePath, { throwIfNoEntry: false }));
  const loadOptions = { devicePath, explicitPolicy: Boolean(opts.policy), allProfiles: action === 'registry' };
  const { policy, profileFiles, resolvedPolicy, commonPresent, commonDescription, profileDescriptions } = readLaunchPolicy(names, policyPath, loadOptions);
  const conflicts = action === 'preview' ? [] : undefined;
  const layers = policy.version === 2 ? selectedEnvLayers(policy, names) : [];
  const assembly = layers.length ? mergeAssemblyLayers(layers, conflicts) : undefined;
  const output = opts.json ? data => outputJson(data, io.redact) : (report, device) => {
    if (action === 'registry') return printRegistry(report, launchVariables, io.redact);
    if (!['preview', 'doctor', 'resolve'].includes(action)) return printOperation(action, report, io.redact);
    const description = names.length ? names.map(name => profileDescriptions?.[name]).filter(Boolean).join(' · ') : commonDescription;
    printPreview(report, { flags: { skills, mcp, hooks }, layers, assembly, device, description, action, redact: io.redact });
  };
  const variables = launchDeclarations(policy, names, dotenv, conflicts);
  const ambient = overlayLaunchVariables(overlayLaunchVariables(process.env, variables), dotenv);
  const entry = resolveEntry(ambient);
  if (entry) opts.engine = entry.engine;
  const nativeAmbient = entry?.root ? overlayLaunchVariables(ambient, [[entry.key, entry.root]]) : ambient;
  const beforeLaunch = nativeLaunch ? launchBanner(opts.engine ?? program, agentArgv, projectEnv, opts.quiet) : undefined;
  io.redact = launchPathRedactor([...variables, ...dotenv]);
  const launchVariables = launchVariableView(variables, projectEnv?.variables ?? dotenv);
  const variableView = {
    ...(entry && { entry: { program: entry.program, engine: entry.engine } }),
    ...(launchVariables.length && { launchVariables }),
    ...(previewArgv !== undefined && { nativeArguments: describeNativeArgs(opts.engine, previewArgv) }),
    ...(conflicts && { selection: { envs: names.map(name => ({ name, source: projectEnv?.source ?? 'cli' })),
      dotenvPath: projectEnv?.dotenvPath ?? null, conflicts } }),
  };
  const deviceInput = opts.device ? readLaunchDevice(devicePath, 'DEVICE_REQUIRED') : undefined;
  const sessionEngine = ['pi', 'claude'].includes(opts.engine);
  const nativeAdapter = sessionEngine && !opts.project && !opts.simulate &&
    (inspecting || nativeLaunch && !opts.native && !opts.auth) && policy.version === 2;
  const explicitPlan = opts.policy || opts.device || opts.project || opts.workspace || opts.role || opts.expect ||
    opts.auth || opts.native || opts['allow-limited'] || opts.codexProfile;
  const directEngine = opts.engine && opts.engine !== 'dsh' && policy.version === 2 &&
    !hasAssemblyRequests(assembly) && !explicitPlan && (nativeLaunch || action === 'preview');
  const readDevice = () => hasDevice ? readLaunchDevice(devicePath, 'DEVICE_REQUIRED') : undefined;
  const declaredDevice = directEngine && (commonPresent || profile !== undefined) ? readDevice() : undefined;
  const configured = declaredDevice?.engines?.[opts.engine]?.executable;
  const direct = !opts.engine && nativeLaunch || directEngine &&
    (entry || !configured || sessionEngine && process.platform !== 'linux');
  const dshPreview = opts.engine === 'dsh' && previewArgv !== undefined && !opts.project && !opts.simulate;
  if (direct || dshPreview) {
    const helper = launchKeyHelper(variables, policyPath, devicePath);
    if (nativeLaunch) {
      if (configured) validateDevice(declaredDevice, policy, { platform: process.platform });
      const spec = entry ?? (opts.engine && (process.platform === 'win32' || configured)
        ? executable(declaredDevice ?? {}, opts.engine, ambient) : programEntry(program, ambient));
      return [policy, declaredDevice, { engine: opts.engine }, { agentArgv, beforeLaunch,
        direct: { program: opts.engine ?? program, spec, variables, helper, dotenv, env: ambient } }];
    } else {
      output({ engine: opts.engine, ...(profile && { env: profile }), mode: 'native-launch',
        ...(opts.engine !== 'dsh' && { pollution: contamination(opts.engine, process.cwd(), nativeAmbient) }),
        launchVariables, ...variableView, executionAllowed: false });
    }
    return;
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
    return selection.issues.length ? 2 : undefined;
  }
  requireThat(opts.engine && (hasDevice || policy.version === 2), '装配/运行需要 --engine 和可信设备 TOML', 'DEVICE_REQUIRED');
  const trustDevice = input => policy.version === 2 ? withWorkspaceTrust(input, context) : input;
  const localDevice = deviceInput ?? declaredDevice ?? readDevice();
  const device = trustDevice(validateDevice(localDevice ?? { version: 1, platform: process.platform }, policy, { platform: process.platform }));
  const configRoot = path.dirname(resolvedPolicy);
  const configurationSources = [...(commonPresent ? [policyPath] : []), ...(localDevice ? [devicePath] : []), ...profileFiles];
  requireTrustedConfiguration(device, ...configurationSources);
  managedLaunchVariables(variables);
  const helper = launchKeyHelper(variables, policyPath, devicePath);
  const launchEnvironment = env => applyLaunchKeys(dotenv.length
    ? overlayLaunchVariables(Object.fromEntries(dotenv), Object.entries(env)) : env, variables, helper);
  const target = nativeAdapter && !entry && opts.engine === 'pi' ? managedPiDevice(device, ambient) : { device };
  const callerEnv = target.installRoot ? { ...ambient, PI_MANAGED_INSTALL_ROOT: target.installRoot } : ambient;
  const planOptions = { configRoot, configurationSources, ambient: nativeAmbient, entryRoot: Boolean(entry?.root) };
  const plan = nativeAdapter ? prepareNativeSession(policy, device, context, target.installRoot ? callerEnv : nativeAmbient)
    : prepare(policy, device, context, { ...planOptions, inspectNativeSources: !nativeLaunch && action !== 'run' });
  if (nativeAdapter && inspecting) {
    const { view } = plan;
    if (action === 'doctor') {
      const { version, compatible } = probeNativeSession(target, device, context.engine, ambient);
      view.installed = { version, compatible };
    }
    output({ ...view, pollution: contamination(opts.engine, context.workspace, nativeAmbient), ...variableView });
    return view.issues.length ? 2 : undefined;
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
      if (projectEnv) requireThat(JSON.stringify(projectLaunchSelection(requestedEnvs)) === JSON.stringify(projectEnv),
        'The project launch environment changed before launch.', 'CONFIG_DRIFT');
      if (entry) requireThat(JSON.stringify(resolveEntry(ambient)) === JSON.stringify(entry),
        'The native wrapper changed before launch.', 'CONFIG_DRIFT');
    };
    if (nativeAdapter) requireThat(!opts.workspace && !opts.role && !opts.expect && !opts['allow-limited'],
      'The native Pi and Claude entry uses the current directory and accepts --env.', 'LAUNCH_SYNTAX');
    return [policy, device, context, { auth: opts.auth, native: opts.native, expect: opts.expect, allowLimited: opts['allow-limited'],
      prompt, agentArgv, plan, configRoot, configurationSources, checkConfiguration, ambient, nativeAmbient, entry, launchEnvironment, beforeLaunch,
      ...(nativeAdapter && { sessionTarget: target, callerEnv }) }];
  }
  if (action === 'doctor') {
    const info = engineView(doctor(policy, device, context, { ...planOptions, ambient, plan, entry }), opts.engine, variableView);
    output(info);
    return info.issues.length || info.launchBlocked ? 2 : undefined;
  }
  const store = ['apply', 'diff'].includes(action) ? new SessionStore() : null;
  if (action === 'apply') return output(store.apply(plan, { expect: opts.expect }));
  if (action === 'diff') output(compare(opts.against ? store.verify(opts.against) : null, plan.view));
  else output(engineView(plan.view, opts.engine, variableView));
  return plan.view.issues.length ? 2 : undefined;
}

export const runPlan = action => (invocation, io) => {
  const result = prepareCommand(action, invocation, io);
  return Array.isArray(result) ? run(...result) : result;
};
