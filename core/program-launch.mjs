import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { executable } from './adapters.mjs';
import { hasAssemblyRequests, mergeAssembly, mergeLaunchVariables, validateLaunchVariables } from './assembly.mjs';
import { AcmError, defaultDevicePath, defaultPolicyPath, hasCommonPolicy, isId, loadPolicy, readUserConfig, requireThat } from './config.mjs';
import { pythonCommand } from './host.mjs';
import { requireTrustedConfiguration, verifyPolicyRoot } from './plan.mjs';

const windows = process.platform === 'win32';
const executableExtensions = ['.com', '.exe'];
const execBridge = fileURLToPath(new URL('./acm-exec.py', import.meta.url));

function launchConfiguration(name, unmanagedEngine) {
  requireThat(name === undefined || isId(name), 'Invalid ACM env name.', 'ACM_PROFILE_SOURCE');
  const policyPath = defaultPolicyPath();
  const root = path.dirname(policyPath);
  const commonPresent = hasCommonPolicy(policyPath);
  if (name === undefined && !commonPresent) return { variables: [] };
  requireThat(fs.lstatSync(root, { throwIfNoEntry: false }), 'The selected ACM env does not exist.', 'ACM_PROFILE_SOURCE');
  let device;
  const readLocalDevice = () => {
    const devicePath = defaultDevicePath(policyPath);
    const relative = path.relative(fs.realpathSync(root), devicePath);
    requireThat(path.isAbsolute(relative) || relative.startsWith('..' + path.sep),
      'Program launch requires a device TOML outside the ACM env config root.', 'CONFIG_TRUST');
    requireThat(fs.lstatSync(devicePath, { throwIfNoEntry: false })?.isFile(),
      'The external device TOML is missing or is not a regular file.', 'CONFIG_TRUST');
    requireTrustedConfiguration({}, devicePath);
    device = readUserConfig(devicePath, 'device');
    requireThat(device?.version === 1 && device.platform === process.platform,
      'Invalid device TOML version or platform.', 'CONFIG_TRUST');
    return devicePath;
  };
  const linked = fs.realpathSync(root) !== root;
  const policyOptions = { profile: name, allowMissingCommon: !commonPresent };
  const resolved = linked
    ? verifyPolicyRoot(policyPath, readLocalDevice(), { policyRoot: device.policyRoot }, policyOptions)
    : verifyPolicyRoot(policyPath, undefined, undefined, policyOptions);
  if (commonPresent) requireTrustedConfiguration({}, resolved);
  const { policy, profileFiles } = loadPolicy(resolved, policyOptions);
  requireTrustedConfiguration({}, ...profileFiles);
  const profile = policy.acmProfiles?.[name];
  if (unmanagedEngine) {
    requireThat(policy.version === 2 && !hasAssemblyRequests(mergeAssembly(policy, profile)),
      'Native launch configuration changed before execution.', 'CONFIG_DRIFT');
  }
  const variables = mergeLaunchVariables(policy, profile);
  const secretVariables = variables.filter(([, value]) => typeof value !== 'string');
  if (!secretVariables.length) return { variables };

  requireThat(process.platform === 'linux', 'agent-key references require the Linux agent-key integration.', 'LAUNCH_SECRET');
  if (!device) readLocalDevice();
  const approvals = device.launchAgentKeys ?? {};
  validateLaunchVariables(approvals, 'device.launchAgentKeys', true);
  for (const [name, { agent_key }] of secretVariables) {
    requireThat(Object.hasOwn(approvals, name) && approvals[name] === agent_key,
      `No matching local agent-key approval for ${name}.`, 'LAUNCH_SECRET');
  }
  const helper = path.join(os.homedir(), '.local', 'bin', 'agent-key');
  try {
    requireTrustedConfiguration({}, fs.realpathSync(helper));
    fs.accessSync(helper, fs.constants.X_OK);
  } catch {
    throw new AcmError('LAUNCH_SECRET', 'The trusted user-local agent-key executable is unavailable.');
  }
  return { variables, helper };
}

function findProgram(program, searchPath) {
  const explicit = (windows ? /[\\/:]/ : /\//).test(program);
  const extension = path.extname(program).toLowerCase();
  if (windows && ['.bat', '.cmd', '.ps1'].includes(extension)) {
    throw new AcmError('PROGRAM_EXEC', 'Select cmd.exe or PowerShell explicitly to run a shell script.');
  }
  const suffixes = windows && !extension ? executableExtensions : [''];
  const directories = explicit ? [''] : searchPath.split(path.delimiter);
  let unusable = false;
  for (const dir of directories) {
    const folder = windows ? dir.replace(/^"(.*)"$/, '$1') : dir;
    for (const suffix of suffixes) {
      const candidate = explicit ? path.resolve(program + suffix) : path.resolve(folder, program + suffix);
      try {
        if (!fs.statSync(candidate).isFile()) continue;
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch (error) {
        if (!['ENOENT', 'ENOTDIR'].includes(error.code)) unusable = true;
      }
    }
  }
  throw unusable
    ? new AcmError('PROGRAM_EXEC', 'The requested program is not executable.')
    : new AcmError('PROGRAM_NOT_FOUND', 'The requested program was not found in the launch environment.');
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

export async function runProgram(program, args, name, { unmanagedEngine = false } = {}) {
  requireThat(windows || typeof process.execve === 'function',
    'Direct program launch on Unix requires Node.js 22.15 or a later version with process.execve.', 'PROGRAM_RUNTIME');
  const { variables, helper } = launchConfiguration(name, unmanagedEngine);
  const env = Object.assign(Object.create(null), process.env);
  const keyOf = new Map(windows ? Object.keys(env).map(key => [key.toUpperCase(), key]) : []);
  for (const [name, value] of variables) {
    const inherited = keyOf.get(name.toUpperCase());
    if (inherited) delete env[inherited];
    if (typeof value === 'string') env[name] = value;
  }
  const launchPath = Object.keys(env).find(key => windows ? key.toUpperCase() === 'PATH' : key === 'PATH');
  if (windows && unmanagedEngine) {
    const { file, prefix } = executable({}, program, env, { nativeNpmEntrypoint: true });
    return runWindowsProgram(file, [...prefix, ...args], env);
  }
  const target = findProgram(program, launchPath ? env[launchPath] : windows ? '' : '/usr/bin:/bin');
  if (windows) return runWindowsProgram(target, args, env);
  // Node 22 aborts on execve failures. Replace it with the same trusted Python
  // used by the config parser so target errors are handled before printing anything.
  const python = pythonCommand();
  const bridgeKey = 'ACM_PROGRAM_LAUNCH_INTERNAL';
  const payload = JSON.stringify({ variables, helper, original: process.env[bridgeKey], lcCtype: process.env.LC_CTYPE });
  requireThat(Buffer.byteLength(payload) <= 64 * 1024, 'Launch variable declarations exceed 64 KiB.', 'LAUNCH_ENV');
  try {
    process.execve(python, [python, '-IBS', execBridge, target, program, ...args],
      { ...process.env, [bridgeKey]: payload });
  } catch {
    // Native launch errors may contain caller-controlled paths.
  }
  throw new AcmError('PROGRAM_EXEC', 'The operating system could not execute the requested program.');
}
