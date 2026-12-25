import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { AcmError, requireThat, tomlLiteral as tomlString } from './config.mjs';
import { instructionTargets } from './adapters.mjs';
import { pythonCommand } from './host.mjs';
import { overlayLaunchVariables } from './program-launch.mjs';

const windows = process.platform === 'win32';
const execBridge = fileURLToPath(new URL('./acm-exec.py', import.meta.url));
const bridgeKey = 'ACM_PROGRAM_LAUNCH_INTERNAL';

const powerShellCommand = '$payload = ConvertFrom-Json -InputObject $env:ACM_WRAPPER_ARGV\n' +
  'Remove-Item Env:ACM_WRAPPER_ARGV\n$argv = @($payload.argv | ForEach-Object { [string]$_ })\n' +
  '& $payload.script @argv\nexit $LASTEXITCODE';

function entryInvocation(spec, argv, env) {
  if (!spec.script) return { args: [...spec.prefix, ...argv], env };
  const encoded = Buffer.from(powerShellCommand, 'utf16le').toString('base64');
  return { args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    env: { ...env, ACM_WRAPPER_ARGV: JSON.stringify({ script: spec.script, argv }) } };
}

export function nativeLaunchArgs(session, plan, prompt, agentArgv) {
  const { view, native } = plan;
  const { engine } = view.context;
  const args = [...native.args];
  const target = view.instructions.target;
  if (engine === 'codex') {
    if (args[0] === '--no-daemon' && agentArgv?.slice(0, agentArgv.includes('--') ? agentArgv.indexOf('--') : undefined).includes('--no-daemon')) args.shift();
    if (target === instructionTargets.codex) args.push('-c', `developer_instructions=${tomlString(plan.contents.get(target).toString('utf8'))}`);
  } else {
    for (const item of view.items.filter(({ mode }) => mode !== 'disabled')) args.push('--skill', path.join(session, 'bundle/skills', item.id));
    if (target === instructionTargets.pi) args.push('--append-system-prompt', path.join(session, target));
  }
  if (agentArgv !== undefined) args.push(...agentArgv);
  else if (prompt !== undefined) args.push('--', prompt);
  return args;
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

export function applyLaunchKeys(env, variables, helper) {
  if (!helper) return env;
  const references = variables.filter(([, value]) => typeof value !== 'string');
  const result = spawnSync(pythonCommand(), ['-IBS', execBridge, '--resolve-keys'], {
    input: JSON.stringify({ helper, variables: references }), encoding: 'utf8', timeout: 10000, maxBuffer: 1024 * 1024,
  });
  requireThat(result.status === 0, 'An approved agent-key lookup failed.', 'LAUNCH_SECRET');
  return overlayLaunchVariables(env, JSON.parse(result.stdout));
}

async function runWindowsProgram(target, args, env) {
  // Windows delivers console control events to attached processes itself.
  // Keep ACM waiting for the child's exit code instead of handling Ctrl+C twice.
  const consoleEvent = () => {};
  process.on('SIGINT', consoleEvent);
  process.on('SIGBREAK', consoleEvent);
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn(target, args, { env, stdio: 'inherit', shell: false });
      child.once('error', () => reject(new AcmError('PROGRAM_EXEC', 'Windows could not start the requested executable.')));
      child.once('exit', (code, signal) => resolve(code ?? 128 + (os.constants.signals[signal] ?? 0)));
    });
  } finally {
    process.off('SIGINT', consoleEvent);
    process.off('SIGBREAK', consoleEvent);
  }
}

export async function runProgram(program, args, spec, { variables, helper, dotenv, env, beforeLaunch }) {
  // The Unix transport uses process.execve, introduced in Node 22.15.
  // https://nodejs.org/docs/latest-v22.x/api/process.html#processexecvefile-args-env
  requireThat(windows || typeof process.execve === 'function',
    'Direct program launch on Unix requires Node.js 22.15 or a later version with process.execve.', 'PROGRAM_RUNTIME');
  if (windows) {
    beforeLaunch?.();
    const invocation = entryInvocation(spec, args, env);
    return runWindowsProgram(spec.file, invocation.args, invocation.env);
  }
  // Node 22 aborts on execve failures. Replace it with the same trusted Python
  // used by the config parser so target errors are handled before printing anything.
  const python = pythonCommand();
  const bridgeEnv = { ...process.env };
  const dotenvChunks = [];
  if (dotenv.length) {
    // Keep project variables out of Python's own startup environment. Split
    // the transfer so the OS limit for one environment entry is not shared by the entire file.
    const encoded = Buffer.from(JSON.stringify(dotenv)).toString('base64');
    let suffix = 0;
    for (let offset = 0; offset < encoded.length; offset += 65536) {
      let key;
      do { key = `${bridgeKey}_${suffix++}`; } while (Object.hasOwn(bridgeEnv, key));
      bridgeEnv[key] = encoded.slice(offset, offset + 65536);
      dotenvChunks.push(key);
    }
  }
  const payload = JSON.stringify({ variables, helper, original: process.env[bridgeKey], lcCtype: process.env.LC_CTYPE, dotenvChunks });
  requireThat(Buffer.byteLength(payload) <= 64 * 1024, 'Launch variable declarations exceed 64 KiB.', 'LAUNCH_ENV');
  try {
    beforeLaunch?.();
    process.execve(python, [python, '-IBS', execBridge, spec.file, program, ...spec.prefix, ...args],
      { ...bridgeEnv, [bridgeKey]: payload });
  } catch {
    // Native launch errors may contain caller-controlled paths.
  }
  throw new AcmError('PROGRAM_EXEC', 'The operating system could not execute the requested program.');
}
