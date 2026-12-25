import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mergeLaunchVariableLayers, selectedEnvLayers, validateLaunchVariables } from './assembly.mjs';
import { AcmError, defaultDevicePath, defaultPolicyPath, hasCommonPolicy, isId, loadPolicy, readUserConfig, requireThat } from './config.mjs';
import { requireTrustedConfiguration, verifyPolicyRoot } from './plan.mjs';
import { envKey } from './project-env.mjs';

const windows = process.platform === 'win32';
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
