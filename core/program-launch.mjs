import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { executable } from './adapters.mjs';
import { mergeLaunchVariableLayers, selectedEnvLayers, validateLaunchVariables } from './assembly.mjs';
import { AcmError, defaultDevicePath, defaultPolicyPath, hasCommonPolicy, isId, loadPolicy, readUserConfig, requireThat } from './config.mjs';
import { pythonCommand } from './host.mjs';
import { requireTrustedConfiguration, verifyPolicyRoot } from './plan.mjs';
import { envKey } from './project-env.mjs';
import { entryInvocation } from './engine-entry.mjs';

const windows = process.platform === 'win32';
const executableExtensions = ['.com', '.exe'];
const execBridge = fileURLToPath(new URL('./acm-exec.py', import.meta.url));
const bridgeKey = 'ACM_PROGRAM_LAUNCH_INTERNAL';

export function readLaunchPolicy(selection, policyPath = defaultPolicyPath(), { devicePath, explicitPolicy, allProfiles, listInvalid } = {}) {
  const names = Array.isArray(selection) ? selection : selection === undefined ? [] : [selection];
  requireThat(names.every(isId), 'Invalid ACM env name.', 'ACM_PROFILE_SOURCE');
  const root = path.dirname(policyPath);
  const commonPresent = hasCommonPolicy(policyPath);
  if (!explicitPolicy && !commonPresent && !names.length && (!allProfiles || !fs.existsSync(root))) {
    return { policy: { version: 2 }, profileFiles: [], resolvedPolicy: policyPath, commonPresent };
  }
  requireThat(fs.lstatSync(root, { throwIfNoEntry: false }),
    names.length ? `ACM env does not exist: ${names[0]}.` : 'The ACM configuration root does not exist.', 'ACM_PROFILE_SOURCE');
  const linked = fs.realpathSync(root) !== root;
  const policyOptions = { profiles: names, allProfiles, listInvalid, allowMissingCommon: !explicitPolicy && !commonPresent };
  if (linked) devicePath ??= defaultDevicePath(policyPath, { explicit: explicitPolicy });
  const resolvedPolicy = linked
    ? verifyPolicyRoot(policyPath, devicePath, readLaunchDevice(devicePath, 'CONFIG_TRUST'), policyOptions)
    : verifyPolicyRoot(policyPath, undefined, undefined, policyOptions);
  if (commonPresent) requireTrustedConfiguration({}, resolvedPolicy);
  const loaded = loadPolicy(resolvedPolicy, policyOptions);
  requireTrustedConfiguration({}, ...loaded.profileFiles);
  return { ...loaded, resolvedPolicy, commonPresent };
}

export function readLaunchDevice(devicePath, errorCode) {
  if (path.extname(devicePath) !== '.toml') return readUserConfig(devicePath, 'device');
  requireThat(fs.lstatSync(devicePath, { throwIfNoEntry: false })?.isFile(),
    'The local device TOML is missing or is not a regular file.', errorCode);
  requireTrustedConfiguration({}, devicePath);
  const device = readUserConfig(devicePath, 'device');
  requireThat(device?.version === 1 && device.platform === process.platform,
    'Invalid device TOML version or platform.', 'CONFIG_TRUST');
  return device;
}

export function launchDeclarations(policy, selection, dotenv = [], conflicts) {
  const names = Array.isArray(selection) ? selection : selection === undefined ? [] : [selection];
  const declared = mergeLaunchVariableLayers(selectedEnvLayers(policy, names), conflicts);
  const projectKeys = new Set(dotenv.map(([name]) => envKey(name)));
  const variables = declared.filter(([name]) => !projectKeys.has(envKey(name)));
  requireThat(Buffer.byteLength(JSON.stringify(variables)) <= 64 * 1024,
    'Launch variable declarations exceed 64 KiB.', 'LAUNCH_ENV');
  return variables;
}

export const launchVariableView = (variables, dotenv = []) => [
  ...variables.map(([name, value]) => ({ name, source: typeof value === 'string' ? 'literal' : 'agent-key' })),
  ...dotenv.map(([name]) => ({ name, source: 'dotenv' })),
];

export function launchKeyHelper(variables, policyPath, devicePath) {
  if (variables.every(([, value]) => typeof value === 'string')) return;
  requireThat(process.platform === 'linux', 'agent-key references require the Linux agent-key integration.', 'LAUNCH_SECRET');
  devicePath ??= defaultDevicePath(policyPath);
  const root = fs.realpathSync(path.dirname(policyPath));
  const device = readLaunchDevice(devicePath, 'LAUNCH_SECRET');
  for (const file of [devicePath, fs.realpathSync(devicePath)]) {
    const relative = path.relative(root, file);
    requireThat(path.isAbsolute(relative) || relative.startsWith('..' + path.sep),
      'agent-key approval must use a device TOML outside the ACM env config root.', 'CONFIG_TRUST');
  }
  const approvals = device.launchAgentKeys ?? {};
  validateLaunchVariables(approvals, 'device.launchAgentKeys', true);
  for (const [name, value] of variables.filter(([, value]) => typeof value !== 'string')) {
    requireThat(Object.hasOwn(approvals, name) && approvals[name] === value.agent_key,
      `No matching local agent-key approval for ${name}.`, 'LAUNCH_SECRET');
  }
  try {
    const helper = fs.realpathSync(path.join(os.homedir(), '.local', 'bin', 'agent-key'));
    requireTrustedConfiguration({}, helper);
    fs.accessSync(helper, fs.constants.X_OK);
    return helper;
  } catch {
    throw new AcmError('LAUNCH_SECRET', 'The trusted user-local agent-key executable is unavailable.');
  }
}

export function overlayLaunchVariables(ambient, variables) {
  const env = Object.assign(Object.create(null), ambient);
  const keyOf = new Map(windows ? Object.keys(env).map(key => [envKey(key), key]) : []);
  for (const [name, value] of variables) {
    const key = envKey(name);
    const inherited = windows ? keyOf.get(key) : name;
    if (inherited) delete env[inherited];
    if (typeof value === 'string') env[name] = value;
    if (windows) keyOf.set(key, name);
  }
  return env;
}

export function managedLaunchVariables(variables) {
  // A secret can only be applied at launch. Never let it change the discovery
  // roots, loader options or resource switches already checked by the adapter.
  const controls = /^(?:HOME|USERPROFILE|APPDATA|LOCALAPPDATA|XDG_.*|NODE_OPTIONS|NODE_PATH|LD_.*|DYLD_.*|BASH_ENV|ENV|PATH|GIT_.*|CODEX_HOME|PI_CODING_AGENT_DIR|PI_CODING_AGENT_SESSION_DIR|PI_MANAGED_INSTALL_ROOT|PI_OFFLINE|CLAUDE_CONFIG_DIR|CLAUDE_CODE_(?:PLUGIN_DIRS|SAFE_MODE|RESTRICTED)|ENABLE_CLAUDEAI_MCP_SERVERS)$/i;
  requireThat(!variables.some(([name, value]) => typeof value !== 'string' && controls.test(name)),
    'A managed agent discovery or loader variable requires a plain string.', 'LAUNCH_ENV');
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

export async function runProgram(program, args, names, { unmanagedEngine = false, policyPath = defaultPolicyPath(), policy,
  device, devicePath, dotenv = [], beforeLaunch, entry } = {}) {
  requireThat(windows || typeof process.execve === 'function',
    'Direct program launch on Unix requires Node.js 22.15 or a later version with process.execve.', 'PROGRAM_RUNTIME');
  policy ??= readLaunchPolicy(names, policyPath).policy;
  const variables = launchDeclarations(policy, names, dotenv);
  const helper = launchKeyHelper(variables, policyPath, devicePath);
  const env = overlayLaunchVariables(overlayLaunchVariables(process.env, variables), dotenv);
  const launchPath = Object.keys(env).find(key => windows ? key.toUpperCase() === 'PATH' : key === 'PATH');
  const spec = entry ?? (unmanagedEngine && (windows || device)
    ? executable(device ?? {}, program, env)
    : { file: findProgram(program, launchPath ? env[launchPath] : windows ? '' : '/usr/bin:/bin'), prefix: [] });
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
