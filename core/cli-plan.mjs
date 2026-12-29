import fs from 'node:fs';
import path from 'node:path';
import { AcmError, defaultDevicePath, defaultPolicyPath, engines, requireThat, resolveSelection, validateDevice } from './config.mjs';
import { contamination, executable, probeVersion } from './adapters.mjs';
import { assemblyAssets, compare, doctor, prepare } from './plan.mjs';
import { run } from './run.mjs';
import { managedPiDevice, prepareNativeSession, probeNativeSession } from './session-assembly.mjs';
import { SessionStore } from './store.mjs';
import { hasAssemblyRequests, mergeAssemblyLayers, selectedEnvLayers } from './assembly.mjs';
import { launchDeclarations, launchKeyHelper, launchVariableView,
  overlayLaunchVariables, readLaunchDevice, readLaunchPolicy } from './program-launch.mjs';
import { printPreview } from './cli-preview.mjs';
import { engineView, outputJson, printOperation, printRegistry } from './cli-report.mjs';
import { launchPathRedactor, projectLaunchSelection } from './project-env.mjs';
import { describeNativeArgs, launchBanner } from './launch-output.mjs';
import { programEntry } from './native-discovery.mjs';
import { applyLaunchKeys } from './native-launch.mjs';
import { engineEntry } from './engine-entry.mjs';
import { hasExecutable } from './portable-assets.mjs';
import { omitIdenticalCodexHookArgs, prepareManagedHooks, selectManagedHooks } from './managed-hooks.mjs';
import { compareEnginePlans } from './engine-consistency.mjs';

function prepareCommand(action, { opts: { skills, mcp, hooks, ...opts }, prompt, previewArgv, agentArgv,
  program, entry: parsedEntry }, io, capture) {
  const inspecting = ['preview', 'doctor'].includes(action);
  const reviewArgs = opts['hook-review-args'];
  if (reviewArgs) requireThat(opts.json && (opts.engine === 'codex' || opts.entry),
    'Hook review arguments require --json and a Codex engine or entry.');
  const nativeLaunch = agentArgv !== undefined;
  const useProjectEnv = nativeLaunch || inspecting;
  const requestedEnvs = typeof opts.env === 'string' ? [opts.env] : opts.env;
  const projectEnv = useProjectEnv ? projectLaunchSelection(requestedEnvs) : undefined;
  const names = projectEnv?.names ?? (Array.isArray(opts.env) ? opts.env : opts.env === undefined ? [] : [opts.env]);
  const profile = names.at(-1);
  const dotenv = projectEnv?.launchVariables ?? [];
  const entryName = parsedEntry?.program ?? opts.entry;
  const possibleEntry = entryName ?? (nativeLaunch && !opts.engine ? program : undefined);
  const policyPath = opts.policy ? path.resolve(opts.policy) : defaultPolicyPath();
  const devicePath = opts.device ? path.resolve(opts.device) : defaultDevicePath(policyPath, { explicit: Boolean(opts.policy) });
  const hasDevice = Boolean(fs.lstatSync(devicePath, { throwIfNoEntry: false }));
  const loadOptions = { explicitPolicy: Boolean(opts.policy), allProfiles: action === 'registry' };
  const { policy, commonPresent, commonDescription, profileDescriptions } = readLaunchPolicy(names, policyPath, loadOptions);
  const conflicts = action === 'preview' ? [] : undefined;
  const layers = selectedEnvLayers(policy, names);
  const resolvedEnvs = layers.slice(1).map(([name]) => name);
  const assembly = mergeAssemblyLayers(layers, conflicts);
  const skillFiles = action === 'preview' && !opts.json ? new Map() : undefined;
  const nativeGuidance = skillFiles && [];
  const output = capture ? report => capture(report, assembly) : opts.json ? data => outputJson(data, io.redact) : (report, device) => {
    if (action === 'registry') return printRegistry(report, launchVariables, io.redact);
    if (!['preview', 'doctor', 'resolve'].includes(action)) return printOperation(action, report, io.redact);
    const description = names.length ? names.map(name => profileDescriptions?.[name]).filter(Boolean).join(' · ') : commonDescription;
    printPreview(report, { flags: { skills: action === 'preview' || skills, mcp, hooks, verbose: opts.verbose },
      layers, assembly, device, description, action, skillFiles, nativeGuidance, redact: io.redact });
  };
  const variables = launchDeclarations(policy, names, dotenv, conflicts);
  const ambient = overlayLaunchVariables(overlayLaunchVariables(process.env, variables), dotenv);
  const entry = possibleEntry ? engineEntry(possibleEntry, ambient) : undefined;
  const entryIssues = opts.entry && !entry ? ['The selected wrapper could not be identified.'] : [];
  if (entry) opts.engine = entry.engine;
  const nativeAmbient = entry?.root ? overlayLaunchVariables(ambient, [[entry.key, entry.root]]) : ambient;
  const beforeLaunch = nativeLaunch ? launchBanner(opts.engine ?? program, agentArgv, projectEnv, opts.quiet) : undefined;
  io.redact = launchPathRedactor([...variables, ...dotenv]);
  const launchVariables = launchVariableView(variables, projectEnv?.variables ?? dotenv);
  let helper;
  if (inspecting || nativeLaunch || action === 'run') {
    try { helper = launchKeyHelper(variables, policyPath, devicePath); }
    catch (error) { entryIssues.push(error.message); }
  }
  const variableView = {
    ...(entry && { entry: { program: entry.program, engine: entry.engine } }),
    ...(launchVariables.length && { launchVariables }),
    ...(previewArgv !== undefined && opts.engine && { nativeArguments: describeNativeArgs(opts.engine, previewArgv) }),
    ...(conflicts && { selection: { envs: names.map(name => ({ name, source: projectEnv?.source ?? 'cli' })),
      ...((resolvedEnvs.length !== names.length || resolvedEnvs.some((name, index) => name !== names[index])) && { resolvedEnvs }),
      dotenvPath: projectEnv?.dotenvPath ?? null, conflicts } }),
  };
  const deviceInput = opts.device ? readLaunchDevice(devicePath) : undefined;
  const sessionEngine = ['pi', 'claude'].includes(opts.engine);
  const nativeAdapter = sessionEngine && !opts.simulate &&
    (inspecting || nativeLaunch);
  const explicitPlan = opts.policy || opts.device || opts.workspace;
  const directEngine = opts.engine &&
    !hasAssemblyRequests(assembly, opts.engine) && !explicitPlan && (nativeLaunch || action === 'preview');
  const readDevice = () => hasDevice ? readLaunchDevice(devicePath) : undefined;
  const declaredDevice = directEngine && (commonPresent || profile !== undefined || ['codex', 'claude'].includes(opts.engine)) ? readDevice() : undefined;
  const configured = declaredDevice?.engines?.[opts.engine]?.executable;
  const direct = !opts.engine && nativeLaunch || directEngine && !declaredDevice?.managedHookAccounts?.[opts.engine] &&
    (entry || !configured || sessionEngine && process.platform !== 'linux');
  if (direct) {
    if (nativeLaunch) {
      if (configured) validateDevice(declaredDevice, policy, { platform: process.platform });
      const spec = entry ?? (opts.engine && (process.platform === 'win32' || configured)
        ? executable(declaredDevice ?? {}, opts.engine, ambient, { probe: false }) : programEntry(program, ambient));
      return [policy, declaredDevice, { engine: opts.engine }, { agentArgv, beforeLaunch,
        direct: { program: opts.engine ?? program, spec, variables, helper, dotenv, env: ambient } }];
    } else {
      output({ issues: entryIssues, engine: opts.engine, ...(profile && { env: profile }), mode: 'native-launch',
        pollution: contamination(opts.engine, process.cwd(), nativeAmbient),
        launchVariables, ...variableView, executionAllowed: false });
    }
    return;
  }
  if (action === 'registry') {
    const envs = Object.keys(policy.acmProfiles ?? {});
    output({ registry: policy.registry ?? {}, hooks: policy.hooks ?? {}, tools: policy.tools ?? {}, instructions: policy.instructions ?? {},
      projects: Object.keys(policy.projects ?? {}), roles: policy.roles ?? [],
      version: 2, assembly: resolveSelection(policy, undefined, {}).assembly, envs, acmProfiles: envs });
    return;
  }
  if (opts.expect) requireThat(/^[a-f0-9]{64}$/.test(opts.expect), '--expect 需要预览中的 64 位 SHA-256');
  const staticOnly = opts.simulate || (['resolve', 'preview'].includes(action) && !opts.engine);
  const context = { acmProfile: profile, ...(names.length > 1 && { acmEnvs: names }), engine: opts.engine,
    workspace: path.resolve(opts.workspace ?? process.cwd()),
    ...(entry?.profile && { entryProfile: entry.profile }) };
  if (staticOnly) {
    const device = opts.device ? deviceInput : undefined;
    const selection = resolveSelection(policy, device, { ...context, alias: opts.alias ?? null });
    let previewDevice = device;
    if (action === 'preview' && !opts.json && assembly && hasDevice && !previewDevice) {
      try { previewDevice = readLaunchDevice(devicePath); }
      catch { /* Advisory metadata is unavailable. */ }
    }
    output({ ...selection, issues: [...selection.issues, ...entryIssues], ...(action === 'preview' && selection.assembly && { assembly: { ...selection.assembly,
      skills: selection.assembly.skills.map(row => ({ ...row, origin: 'unknown' })) } }),
      ...variableView, simulation: true, authorization: 'not-checked', executionAllowed: false }, previewDevice);
    return selection.issues.length ? 2 : undefined;
  }
  const localDevice = deviceInput ?? declaredDevice ?? readDevice();
  const device = validateDevice(localDevice ?? { version: 1, platform: process.platform }, policy);
  const scopedHooks = device.managedHookAccounts?.[opts.engine] || opts.engine === 'codex' && assembly.hooks.codex_accounts;
  if (scopedHooks) requireThat(!(entryName && !entry) && !variables.some(([name, value]) => typeof value !== 'string' &&
    ['HOME', 'PATH', opts.engine === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'].includes(name)),
  'Cannot verify the effective managed Hook account home.', 'MANAGED_HOOKS');
  const hookSelection = selectManagedHooks(assembly.hooks, opts.engine, device, nativeAmbient);
  const launchEnvironment = env => applyLaunchKeys(dotenv.length
    ? overlayLaunchVariables(Object.fromEntries(dotenv), Object.entries(env)) : env, variables, helper);
  const target = nativeAdapter && !entry && opts.engine === 'pi' ? managedPiDevice(device, ambient) : { device };
  const callerEnv = target.installRoot ? { ...ambient, PI_MANAGED_INSTALL_ROOT: target.installRoot } : ambient;
  const mcpIssues = [];
  const nativeSources = action === 'doctor' ? [] : undefined;
  const planOptions = { ambient: nativeAmbient, skillFiles, nativeGuidance, nativeSources, ...(inspecting && { checkNativeMcp: (id, command) => {
    if (!hasExecutable(command, ambient, context.workspace)) mcpIssues.push(`MCP ${id}: command is unavailable.`);
  } }) };
  let probedSession;
  const probeSession = () => probedSession ??= probeNativeSession(target, context.engine, ambient);
  const claudeVersion = opts.engine === 'claude' && (nativeLaunch || inspecting) ? () => {
    // A wrapper can change the native runtime after the version probe.
    if (entry || variables.some(([name, value]) => typeof value !== 'string' &&
      ['HOME', 'PATH', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS'].includes(name))) return null;
    try { return probeSession().version; } catch { return null; }
  } : undefined;
  const plan = nativeAdapter ? prepareNativeSession(policy, device, context, target.installRoot ? callerEnv : nativeAmbient,
    nativeGuidance, { argv: agentArgv ?? previewArgv, claudeVersion })
    : prepare(policy, device, context, { ...planOptions, inspectNativeSources: !nativeLaunch && action !== 'run' });
  plan.view.issues.push(...entryIssues, ...mcpIssues, ...[target.issue].filter(Boolean));
  const managed = prepareManagedHooks(hookSelection.ids, {
    context, device, ambient: nativeAmbient, assets: assemblyAssets(device), argv: agentArgv ?? previewArgv,
    version: () => {
      requireThat(!target.issue && !(entryName && !entry) && !entryIssues.length && !variables.some(([name, value]) => typeof value !== 'string' &&
        ['HOME', 'PATH', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_PLUGIN_DIRS', 'PI_CODING_AGENT_DIR'].includes(name)),
      'Managed Hooks require a verifiable native entry and discovery environment.');
      return probeVersion(entry ? {} : target.device, opts.engine, { ambient: nativeAmbient }).version;
    },
  });
  if (hookSelection.account) plan.view[`${opts.engine}HookAccount`] = hookSelection.account;
  if (managed) {
    if (managed.args && plan.native) {
      const args = omitIdenticalCodexHookArgs(plan.native.args, managed.args);
      if (args) {
        plan.native = { ...plan.native, args };
      } else {
        managed.error = 'Legacy and managed Codex Hook projection both claim native session arguments.';
        managed.view.status = 'blocked';
      }
    }
    plan.managedHooks = managed;
    plan.view.managedHooks = managed.view;
    if (managed.error) plan.view.issues.push(managed.error);
  }
  if (reviewArgs) {
    requireThat(managed?.reviewArgs && opts.engine === 'codex', 'No managed Codex Hook slots are waiting for native review.');
    return outputJson({ managedHooks: managed.view, nativeReviewArgv: managed.reviewArgs });
  }
  if (nativeAdapter && inspecting) {
    const { view } = plan;
    if (action === 'doctor') {
      try {
        const { version, compatible } = probeSession();
        view.installed = { version, compatible };
        if (!compatible) view.issues.push(view.compatibleVersionRange
          ? `Installed ${context.engine} ${version} is outside the stable compatible range (${view.compatibleVersionRange}).`
          : `Installed ${context.engine} ${version} is outside the verified range.`);
      } catch (error) {
        view.issues.push(error.message);
      }
    }
    output({ ...view, pollution: contamination(opts.engine, context.workspace, nativeAmbient), ...variableView }, device);
    return (managed?.error || action === 'doctor' && view.issues.length) ? 2 : undefined;
  }
  if (action === 'run') {
    return [policy, device, context, { auth: opts.auth, expect: opts.expect,
      prompt, agentArgv, plan, ambient, nativeAmbient, entry, launchEnvironment, beforeLaunch,
      ...(nativeAdapter && { sessionTarget: target, callerEnv }) }];
  }
  if (action === 'doctor') {
    const info = engineView(doctor(policy, device, context, { ...planOptions, ambient, plan, entry }), opts.engine,
      { ...variableView, ...(nativeSources.length && { nativeSources }) });
    output(info, device);
    return info.issues.length ? 2 : undefined;
  }
  const store = ['apply', 'diff'].includes(action) ? new SessionStore() : null;
  if (action === 'apply') return output(store.apply(plan, { expect: opts.expect }));
  if (action === 'diff') output(compare(opts.against ? store.verify(opts.against) : null, plan.view));
  else {
    const info = engineView(plan.view, opts.engine, variableView);
    output(info, device);
    return (managed?.error || action !== 'preview' && info.issues.length) ? 2 : undefined;
  }
}

export const runPlan = action => (invocation, io) => {
  const result = prepareCommand(action, invocation, io);
  return Array.isArray(result) ? run(...result) : result;
};

export function runEngineDoctor(invocation, io) {
  const all = invocation.opts['all-engines'];
  requireThat(Boolean(all) !== Boolean(invocation.opts.engine), 'doctor requires --engine ENGINE or --all-engines.', 'USAGE');
  if (!all) return prepareCommand('doctor', invocation, io);
  let declaration = {};
  let redact = io.redact;
  const reports = Object.fromEntries(engines.map(engine => {
    let output = {};
    const engineIo = { ...io };
    try {
      prepareCommand('doctor', { ...invocation, opts: { ...invocation.opts, engine } }, engineIo, (report, assembly) => {
        declaration = assembly ?? declaration;
        redact = engineIo.redact;
        output = report;
      });
    } catch (error) {
      if (!(error instanceof AcmError)) throw error;
      output = { issues: [engineIo.redact(error.message)] };
    }
    return [engine, output];
  }));
  const comparison = compareEnginePlans(declaration, reports);
  const failed = comparison.gaps.length || Object.values(comparison.issues).some(issues => issues.length);
  if (invocation.opts.json) outputJson(comparison, redact);
  else {
    console.log(`Adapters: ${comparison.engines.join(', ')}. This check reports plans; verify runtime effects in fresh processes.`);
    for (const { engine, kind, id, status } of comparison.gaps) console.log(`${engine}: ${kind} ${id} (${status})`);
    for (const [engine, issues] of Object.entries(comparison.issues)) for (const issue of issues) console.log(`${engine}: ${redact(issue)}`);
  }
  return failed ? 2 : undefined;
}
