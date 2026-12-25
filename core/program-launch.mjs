import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mergeLaunchVariableLayers, selectedEnvLayers, validateLaunchVariables } from './assembly.mjs';
import { AcmError, defaultDevicePath, defaultPolicyPath, hasCommonPolicy, isId, loadPolicy, readUserConfig, requireThat } from './config.mjs';
import { requireTrustedConfiguration } from './plan.mjs';
import { envKey } from './project-env.mjs';

const windows = process.platform === 'win32';
export function readLaunchPolicy(selection, policyPath = defaultPolicyPath(), { explicitPolicy, allProfiles, listInvalid } = {}) {
  const names = Array.isArray(selection) ? selection : selection === undefined ? [] : [selection];
  requireThat(names.every(isId), 'Invalid ACM env name.', 'ACM_PROFILE_SOURCE');
  const root = path.dirname(policyPath);
  const commonPresent = hasCommonPolicy(policyPath);
  if (!explicitPolicy && !commonPresent && !names.length && (!allProfiles || !fs.existsSync(root))) {
    return { policy: { version: 2 }, profileFiles: [], resolvedPolicy: policyPath, commonPresent };
  }
  const resolvedPolicy = fs.existsSync(root) ? path.join(fs.realpathSync(root), path.basename(policyPath)) : policyPath;
  const policyOptions = { profiles: names, allProfiles, listInvalid, allowMissingCommon: !explicitPolicy && !commonPresent };
  return { ...loadPolicy(resolvedPolicy, policyOptions), resolvedPolicy, commonPresent };
}

export function readLaunchDevice(devicePath) {
  return readUserConfig(devicePath, 'device');
}

export function launchDeclarations(policy, selection, dotenv = [], conflicts) {
  const names = Array.isArray(selection) ? selection : selection === undefined ? [] : [selection];
  const declared = mergeLaunchVariableLayers(selectedEnvLayers(policy, names), conflicts);
  const projectKeys = new Set(dotenv.map(([name]) => envKey(name)));
  return declared.filter(([name]) => !projectKeys.has(envKey(name)));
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

