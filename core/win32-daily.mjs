import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { executable, probeVersion } from './adapters.mjs';
import { requireThat, resolveSelection } from './config.mjs';
import { assemblyAssets, hash, requireExecutableOutsideWorkspace, workspaceForSelection } from './plan.mjs';
import { processExit } from './run.mjs';

const verifiedVersions = { pi: '0.84.2', claude: '2.1.357' };
export function windowsDailyPlan(policy, device, context) {
  const { engine, acmProfile } = context;
  const { assembly } = resolveSelection(policy, device, context);
  const retain = rows => rows.map(row => ({ ...row,
    status: row.mode === 'disabled' ? 'acm-omitted-native-retained' : 'native-retained-unverified' }));
  const hooks = retain(assembly.hooks.selection ?? []);
  const mcp = retain(assembly.mcp);
  const issues = [['Hook', hooks], ['MCP', mcp]].flatMap(([kind, rows]) => rows.filter(row => row.required).map(row =>
    `Windows ${engine} ${verifiedVersions[engine]} required ${kind} ${row.id}: no equivalent native delivery is verified.`));
  const file = assembly.instructions?.file;
  const instruction = file ? assemblyAssets(device).readReference('instructions', file) : undefined;
  const digest = instruction && hash(instruction.body);
  requireThat(!instruction || digest === instruction.approval,
    'The Windows daily instruction is missing its exact device approval.', 'INSTRUCTION_APPROVAL');
  return { instruction, digest, view: {
    engine, ...(acmProfile && { env: acmProfile }), version: verifiedVersions[engine],
    ...(instruction && { instructions: { file, status: 'approved-native-append' } }),
    ...(assembly.rules && { rules: { ...assembly.rules, status: 'native-retained-unverified' } }),
    ...(assembly.hooks.require_native && { nativeHookDiscovery: 'preserved' }),
    skills: retain(assembly.skills), hooks, mcp, subagents: retain(assembly.subagents),
    workflows: retain(assembly.workflows), issues, executionAllowed: false,
  } };
}

export function probeWindowsDaily(device, engine, ambient) {
  const spec = probeVersion(device, engine, {
    ambient, check: (...files) => requireExecutableOutsideWorkspace(device, ...files),
  });
  const direct = engine === 'pi' ? spec.prefix.length === 1 && /[\\/]dist[\\/]cli\.js$/i.test(spec.prefix[0]) :
    spec.prefix.length === 0 && /[\\/]claude\.exe$/i.test(spec.file);
  return { ...spec, compatible: direct && (engine === 'claude' || spec.version === verifiedVersions[engine]) };
}

export async function runWindowsDaily(policy, device, context, args, checkConfiguration, ambient, launchEnvironment, beforeLaunch) {
  const plan = windowsDailyPlan(policy, device, context);
  requireThat(!plan.view.issues.length, plan.view.issues.join(' '), 'SESSION_BINDING_REQUIRED');
  const { engine } = context;
  const cwd = workspaceForSelection(device, context, policy);
  if (!plan.instruction) {
    const spec = executable(device, engine, ambient);
    checkConfiguration();
    return processExit(spec, args, { cwd, env: launchEnvironment(ambient) }, beforeLaunch);
  }
  const spec = probeWindowsDaily(device, engine, ambient);
  requireThat(spec.compatible, engine === 'claude' ? 'Windows Claude needs its native executable for instruction append.' :
    `Windows Pi needs its verified native entry for version ${verifiedVersions.pi}.`, 'ENGINE_VERSION');
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-win-session-'));
  try {
    const file = path.join(stage, 'instruction.md');
    fs.writeFileSync(file, plan.instruction.body, { flag: 'wx', mode: 0o600 });
    checkConfiguration();
    const current = windowsDailyPlan(policy, device, context);
    requireThat(current.digest === plan.digest && current.instruction?.canonical === plan.instruction.canonical,
      'The approved Windows instruction changed before launch.', 'CONFIG_DRIFT');
    const flag = engine === 'pi' ? '--append-system-prompt' : '--append-system-prompt-file';
    return await processExit(spec, [flag, file, ...args], { cwd, env: launchEnvironment(ambient) }, beforeLaunch);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}
