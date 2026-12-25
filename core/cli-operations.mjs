import path from 'node:path';
import { defaultDevicePath, defaultPolicyPath, isId, readUserConfig, requireThat } from './config.mjs';
import { linkSkill, requireTrustedConfiguration, skillDestination } from './plan.mjs';
import { distribute } from './distribution.mjs';
import { portable } from './portable.mjs';
import { SessionStore } from './store.mjs';
import { initConfiguration } from './cli-start.mjs';
import { outputJson, printDevice, printOperation } from './cli-report.mjs';

export function init({ opts }) {
  const result = initConfiguration(opts.env);
  if (opts.json) return outputJson(result);
  const detail = result.status === 'created' ? 'Created' : 'Already exists';
  console.log(`${detail} ${result.path}. Next, run ${result.next}`);
}

export const runPortable = action => ({ opts }) => {
  const result = portable(action, opts);
  printDevice(action, opts, result);
  return ['incomplete', 'interrupted'].includes(result.status) ? 2 : undefined;
};

export const runDistribution = action => ({ opts }) => {
  const result = distribute(action, opts);
  const report = { ...result, envCount: result.profiles };
  return opts.json ? outputJson(report) : printOperation(action, report);
};

export function rollback({ opts }) {
  const result = new SessionStore().rollback(opts.session);
  return opts.json ? outputJson(result) : printOperation('rollback', result);
}

const runSkill = (action, operation) => ({ opts }) => {
  const devicePath = opts.device ? path.resolve(opts.device) : defaultDevicePath(defaultPolicyPath(), { explicit: Boolean(opts.policy) });
  requireThat(isId(opts.id), '技能 ID 需要安全的目录名');
  const device = readUserConfig(devicePath, 'device');
  requireThat(device?.version === 1 && device.platform === process.platform, '设备 TOML 版本或平台无效');
  requireTrustedConfiguration(device, devicePath);
  const result = operation(device, opts.kind, opts.id);
  return opts.json ? outputJson(result) : printOperation(action, result);
};

export const assetPath = runSkill('asset-path', skillDestination);
export const linkAsset = runSkill('link-skill', linkSkill);
