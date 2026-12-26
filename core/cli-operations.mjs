import path from 'node:path';
import { defaultDevicePath, defaultPolicyPath, isId, readUserConfig, requireThat, validateDevice } from './config.mjs';
import { linkSkill, requireTrustedConfiguration, skillDestination } from './plan.mjs';
import { distribute } from './distribution.mjs';
import { portable } from './portable.mjs';
import { SessionStore } from './store.mjs';
import { initConfiguration } from './cli-start.mjs';
import { writeProjectSelection } from './project-env.mjs';
import { outputJson, printDevice, printOperation } from './cli-report.mjs';

export function init({ opts }) {
  const result = initConfiguration(opts.name);
  if (opts.json) return outputJson(result);
  for (const file of result.common ? [result.common, result] : [result]) {
    const detail = file.status === 'created' ? 'Created' : 'Already exists';
    console.log(`${detail} ${file.path}`);
  }
  console.log(`Next, run ${result.next}`);
}

export function use({ opts }) {
  const result = writeProjectSelection(opts.name);
  if (opts.json) return outputJson(result);
  console.log(`Selected ${result.env} in ${result.path}. Next, run acm -- codex`);
}

export const runPortable = action => ({ opts }) => {
  const result = portable(action, opts);
  printDevice(action, opts, result);
  return ['incomplete', 'interrupted'].includes(result.status) ? 2 : undefined;
};

export const runDistribution = action => ({ opts }) => {
  const result = distribute(action, opts);
  const report = { ...result, envCount: result.profiles };
  const failed = (result.thirdPartySkills ?? []).filter(row => row.status === 'failed');
  if (opts.json) outputJson(report);
  else printOperation(action, { ...report, results: result.thirdPartySkills,
    issues: failed.map(({ id, reason }) => `Skill ${id}: ${reason}`) });
  return failed.length ? 2 : undefined;
};

export function rollback({ opts }) {
  const result = new SessionStore().rollback(opts.session);
  return opts.json ? outputJson(result) : printOperation('rollback', result);
}

const runSkill = (action, operation) => ({ opts }) => {
  const devicePath = opts.device ? path.resolve(opts.device) : defaultDevicePath(defaultPolicyPath(), { explicit: Boolean(opts.policy) });
  requireThat(isId(opts.id), '技能 ID 需要安全的目录名');
  const device = validateDevice(readUserConfig(devicePath, 'device'));
  requireTrustedConfiguration(device, devicePath);
  const result = operation(device, opts.kind, opts.id);
  return opts.json ? outputJson(result) : printOperation(action, result);
};

export const assetPath = runSkill('asset-path', skillDestination);
export const linkAsset = runSkill('link-skill', linkSkill);
