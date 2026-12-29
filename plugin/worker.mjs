import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AcmError, defaultDevicePath, defaultPolicyPath, engines, isLocalPath, own, readUserConfig, validateDevice } from '../core/config.mjs';
import { readLaunchPolicy } from '../core/program-launch.mjs';
import { availableAcmProfiles, compare, doctor, prepare } from '../core/plan.mjs';

const cli = fileURLToPath(new URL('../bin/acm.mjs', import.meta.url));
const quoted = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const budgetMs = 1300; // Host has a 2 s deadline; run assembles after this hook returns.
const withDeadline = (pending, end) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new AcmError('HOST_TIMEOUT', 'Orca 工作区查询超时')), Math.max(0, end - performance.now()));
  Promise.resolve(pending).then(resolve, reject).finally(() => clearTimeout(timer));
});
function localRow(list, id) {
  if (!id || list?.truncated || !Array.isArray(list?.workspaces)) return null;
  const rows = list.workspaces.filter((row) => row.id === id);
  const row = rows[0];
  return rows.length === 1 && row.hostId === 'local' && isLocalPath(row.path, process.platform) &&
    !/^(?:[\\/]{2}|\/mnt\/wsl(?:\/|$))/i.test(row.path) ? row : null;
}
function selectionFor(device, workspaceId, engine) {
  const row = own(device.orca, workspaceId) ? device.orca[workspaceId] : undefined;
  return row?.engines?.includes(engine) ? row.acmProfile : undefined;
}

async function configuration(orca, { profile, allProfiles = false, workspaceId, engine, useMapping = true } = {}) {
  const [policyInput, deviceInput] = await Promise.all([orca.settings.get('policyPath'), orca.settings.get('devicePath')]);
  const policyPath = policyInput || defaultPolicyPath();
  const devicePath = deviceInput || defaultDevicePath(policyPath, { explicit: Boolean(policyInput) });
  let device;
  try { device = readUserConfig(devicePath, 'device'); }
  catch (error) {
    if (deviceInput) throw error;
    device = { version: 1, platform: process.platform };
  }
  const mapped = useMapping ? selectionFor(device, workspaceId, engine) : undefined;
  const loaded = readLaunchPolicy(profile ?? mapped, policyPath, { explicitPolicy: Boolean(policyInput), allProfiles, listInvalid: allProfiles });
  const binding = own(device.orca, workspaceId) ? device.orca[workspaceId] : null;
  return { ...loaded, policyPath, devicePath, device: validateDevice(device, loaded.policy), mapped,
    binding: binding && { ...binding, engines: Array.isArray(binding.engines) ? binding.engines.filter(engine => engines.includes(engine)) : [] },
    policyInput, deviceInput };
}

export function launchCommand(event, node, paths, selection) {
  const args = [node || 'node', cli, ...(paths.policyInput ? ['--policy', paths.policyPath] : []),
    ...(paths.deviceInput ? ['--device', paths.devicePath] : []),
    ...(selection.acmProfile ? ['--env', selection.acmProfile] : []), '--'];
  return `${args.map(quoted).join(' ')} ${event.command}`;
}

export default function activate(orca) {
  orca.hooks.on('agent.launch.before', async (event, next) => {
    if (process.platform === 'win32' || !engines.includes(event.agent) || typeof event.command !== 'string' ||
      !event.command.startsWith(event.agent) || !/^(?:\s|$)/.test(event.command.slice(event.agent.length))) return;
    const deadline = performance.now() + budgetMs;
    try {
      if (await withDeadline(orca.settings.get('launchEnabled'), deadline) !== true) return;
      const row = localRow(await withDeadline(orca.host.call('workspace.list'), deadline), event.workspaceId);
      if (!row) return;
      const config = await withDeadline(configuration(orca, { workspaceId: row.id, engine: event.agent }), deadline);
      const node = await withDeadline(orca.settings.get('nodePath'), deadline);
      return next({ ...event, command: launchCommand(event, node, config, { acmProfile: config.mapped }) });
    } catch {
      return;
    }
  });

  orca.panels.handle('acm.inspect', async (input) => {
    const launchEnabled = await orca.settings.get('launchEnabled') === true;
    try {
      const registry = !input?.action || input.action === 'registry';
      if (!registry && !engines.includes(input.engine)) throw new AcmError('ENGINE_REQUIRED', '请选择 codex、pi 或 claude。');
      const current = await orca.host.call('workspace.readContext');
      const row = current?.workspaceId ? localRow(await orca.host.call('workspace.list'), current.workspaceId) : null;
      const intent = input?.selection ?? (input?.acmProfile ? 'profile' : 'mapping');
      const config = await configuration(orca, { profile: !registry && intent === 'profile' ? input.acmProfile : undefined,
        allProfiles: registry, workspaceId: row?.id, engine: input?.engine, useMapping: !registry && intent === 'mapping' });
      const all = { launchEnabled,
        registry: Object.entries(config.policy.registry ?? {}).map(([id, entry]) => ({ id, description: entry.description, source: entry.source })),
        hooks: Object.entries(config.policy.hooks ?? {}).map(([id, hook]) => ({ id, surface: hook.surface, event: hook.event, required: hook.required })),
        tools: Object.keys(config.policy.tools ?? {}), instructions: Object.keys(config.policy.instructions ?? {}), roles: [], projects: [],
        profileErrors: config.profileErrors ?? [],
      };
      if (!row) return { ...all, notice: '没有可验证的本机工作区（不读取远程路径）' };
      const { binding } = config;
      const acmProfiles = availableAcmProfiles(config.policy);
      if (!input?.action || input.action === 'registry') return { ...all, binding, acmProfiles, workspaceId: row.id };
      const context = { acmProfile: input.acmProfile || config.mapped, engine: input.engine, workspace: row.path };
      const planOptions = {};
      const view = ['doctor', 'local-command'].includes(input.action) ? doctor(config.policy, config.device, context, planOptions) :
        prepare(config.policy, config.device, context, planOptions).view;
      let localCommand;
      if (input.action === 'local-command') {
        const command = [context.engine, ...(input.codexProfile ? ['-p', quoted(input.codexProfile)] : [])].join(' ');
        localCommand = launchCommand({ command }, await orca.settings.get('nodePath'), config, context);
      }
      return { ...all, binding, acmProfiles, workspaceId: row.id, view, localCommand, diff: input.action === 'diff' ? compare(null, view) : null };
    } catch (error) { return { launchEnabled, error: error instanceof AcmError ? error.message : '无法读取本机工作区或配置' }; }
  });
}
