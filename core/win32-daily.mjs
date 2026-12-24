import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { probeVersion } from './adapters.mjs';
import { requireThat, resolveSelection } from './config.mjs';
import { assemblyAssets, hash, requireExecutableOutsideWorkspace, workspaceForSelection } from './plan.mjs';
import { processExit } from './run.mjs';

const verifiedVersions = { pi: '0.84.2', claude: '2.1.357' };
const commands = new Set(['auth', 'mcp', 'install', 'remove', 'uninstall', 'upgrade', 'update', 'attach', 'stop',
  'kill', 'purge', 'login', 'logout', 'respawn', 'config', 'agents', 'list']);
const changesSources = /^(?:--continue|--resume|--session(?:-id|-dir)?|--fork(?:-session)?|--teleport|--worktree|--tmux|--bg|--background|--cloud|--remote(?:-control)?|--gateway|--desktop|--environment|--agent-dir|--setting-sources|--settings|--unsafe(?:-mode)?|--dangerously-skip-permissions|--allow-dangerously-skip-permissions|--allow-account-switch|--permission-mode|--bare|--restricted|--safe-mode|--system-prompt(?:-file)?|--append-system-prompt(?:-file)?|--no-context-files|--api-key|--extension|--no-extensions|-e|-ne|--approve|--no-approve|-a|-na|--plugin-dir|--plugin-url)(?:=|$)/;

function checkArguments(args) {
  const boundary = args.indexOf('--');
  const options = boundary < 0 ? args : args.slice(0, boundary);
  requireThat(!commands.has(options[0]) && !options.some(arg => changesSources.test(arg) || /^-[crw]/.test(arg)),
    'This Windows ACM route starts a new session with the existing native discovery, trust and identity.', 'ENGINE_ARGS');
}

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
  requireThat(file, 'The Windows daily environment needs its approved instruction.', 'INSTRUCTION_APPROVAL');
  const instruction = assemblyAssets(device).readReference('instructions', file);
  const digest = hash(instruction.body);
  requireThat(digest === instruction.approval, 'The Windows daily instruction is missing its exact device approval.', 'INSTRUCTION_APPROVAL');
  return { instruction, digest, view: {
    engine, env: acmProfile, version: verifiedVersions[engine],
    instructions: { file, status: 'approved-native-append' },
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
  return { ...spec, compatible: direct && spec.version === verifiedVersions[engine] };
}

export async function runWindowsDaily(policy, device, context, args, checkConfiguration, ambient, launchEnvironment) {
  checkArguments(args);
  const plan = windowsDailyPlan(policy, device, context);
  requireThat(!plan.view.issues.length, plan.view.issues.join(' '), 'SESSION_BINDING_REQUIRED');
  const { engine } = context;
  const spec = probeWindowsDaily(device, engine, ambient);
  requireThat(spec.compatible, `Windows ${engine} needs its verified native entry for version ${verifiedVersions[engine]}.`, 'ENGINE_VERSION');
  const cwd = workspaceForSelection(device, context, policy);
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-win-session-'));
  try {
    const file = path.join(stage, 'instruction.md');
    fs.writeFileSync(file, plan.instruction.body, { flag: 'wx', mode: 0o600 });
    checkConfiguration();
    const current = windowsDailyPlan(policy, device, context);
    requireThat(current.digest === plan.digest && current.instruction.canonical === plan.instruction.canonical,
      'The approved Windows instruction changed before launch.', 'CONFIG_DRIFT');
    const flag = engine === 'pi' ? '--append-system-prompt' : '--append-system-prompt-file';
    if (process.stderr.isTTY) console.error(`ACM Windows ${engine}: approved instruction appended; native Hook, Skill and MCP discovery retained.`);
    return await processExit(spec, [flag, file, ...args], { cwd, env: launchEnvironment(ambient) });
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}
