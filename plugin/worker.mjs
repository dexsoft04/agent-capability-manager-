import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AcmError, engines, isLocalPath, own, readConfig, requireThat, validateDevice, validatePolicy } from '../core/config.mjs';
import { bindWorkspace, canonicalDirectory, compare, doctor, prepare } from '../core/plan.mjs';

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
function trustedNode(value) {
  requireThat(isLocalPath(value, process.platform) && /^node(?:\.exe)?$/.test(path.basename(value)), '请配置受信任的 Node.js 可执行文件路径');
  const canonical = fs.realpathSync(value);
  requireThat(fs.statSync(canonical).isFile(), 'Node.js 路径不是文件');
  fs.accessSync(canonical, fs.constants.X_OK);
  return canonical;
}
async function configuration(orca) {
  const [policyPath, devicePath] = await Promise.all([orca.settings.get('policyPath'), orca.settings.get('devicePath')]);
  requireThat(isLocalPath(policyPath, process.platform) && isLocalPath(devicePath, process.platform), '请在 Orca 插件设置中配置策略和设备 JSON 绝对路径');
  const policy = validatePolicy(readConfig(policyPath, 'policy'));
  const device = validateDevice(readConfig(devicePath, 'device'), policy, { platform: process.platform });
  return { policyPath, devicePath, policy, device };
}
function bindingFor(device, row, engine, kind = row.kind) {
  if (!own(device.orca, row.id)) return null;
  const binding = device.orca[row.id];
  if (!binding.engines.includes(engine)) return null;
  requireThat(row.kind === kind, 'Orca 工作区类型不一致');
  const registered = bindWorkspace(device, binding.project, binding.workspace);
  const actual = canonicalDirectory(row.path, 'Orca 工作区');
  requireThat(path.relative(registered, actual) === '', 'Orca 工作区真实路径和绑定不一致；未接管');
  return { project: binding.project, bot: binding.bot, engine, role: binding.role ?? 'default', workspace: actual };
}
export function launchCommand(event, node, paths, selection, { auth = false, native = false, expect } = {}) {
  requireThat(event.command === selection.engine && selection.engine === event.agent, '只接受与事件引擎一致的无参数原生命令');
  requireThat(event.env && typeof event.env === 'object' && !Array.isArray(event.env) && Object.keys(event.env).length === 0,
    '附带启动环境的命令未经过兼容验证');
  const args = [node, cli, 'run', '--policy', paths.policyPath, '--device', paths.devicePath,
    '--project', selection.project, '--bot', selection.bot, '--engine', selection.engine, '--workspace', selection.workspace,
    '--role', selection.role ?? 'default',
    ...(auth ? ['--auth'] : []), ...(native ? ['--native'] : []), ...(expect ? ['--expect', expect] : [])];
  requireThat(args.every((item) => typeof item === 'string' && !/[\x00-\x1f\x7f]/.test(item)), '控制字符不能出现在启动参数中');
  return `${native ? '' : 'NODE_OPTIONS= NODE_PATH= '}${args.map(quoted).join(' ')}`;
}

export default function activate(orca) {
  orca.hooks.on('agent.launch.before', async (event, next) => {
    // Null/unknown hosts and Windows drive paths can be WSL, per Orca's authoring guide. Fail safe by not injecting.
    if (process.platform === 'win32' || process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP || !event.workspaceId || !engines.includes(event.agent)) return;
    const deadline = performance.now() + budgetMs;
    try {
      if (await withDeadline(orca.settings.get('launchEnabled'), deadline) !== true) return;
    } catch { return; }
    let row;
    try { row = localRow(await withDeadline(orca.host.call('workspace.list'), deadline), event.workspaceId); } catch { return; }
    if (!row) return;
    try {
      const config = await withDeadline(configuration(orca), deadline);
      const context = bindingFor(config.device, row, event.agent, event.workspaceKind);
      if (!context) return;
      // Native overlay is explicit-only: changing an Orca-generated command can drop host session options.
      if (config.device.native?.[context.project]?.[context.engine]) return;
      requireThat(context.engine === 'codex' || context.engine === 'pi', '当前引擎只能在独立终端显式接受限制，不接入 Orca 启动');
      const [nodePath, auth] = await withDeadline(Promise.all([orca.settings.get('nodePath'), orca.settings.get('inheritAuth')]), deadline);
      const command = launchCommand(event, trustedNode(nodePath), config, context, { auth: auth === true });
      requireThat(performance.now() < deadline, 'Orca 启动校验超时；未接管');
      return next({ ...event, command });
    } catch (error) {
      return { deny: error instanceof AcmError ? error.message : 'ACM 无法验证本地配置或启动路径；未运行引擎' };
    }
  });

  orca.panels.handle('acm.inspect', async (input) => {
    const launchEnabled = await orca.settings.get('launchEnabled') === true;
    try {
      const config = await configuration(orca);
      const all = { launchEnabled,
        registry: Object.entries(config.policy.registry).map(([id, entry]) => ({ id, description: entry.description, source: entry.source })),
        hooks: Object.entries(config.policy.hooks ?? {}).map(([id, hook]) => ({ id, surface: hook.surface, event: hook.event, required: hook.required })),
        instructions: Object.keys(config.policy.instructions ?? {}), roles: [...new Set(['default', ...(config.policy.roles ?? [])])],
        projects: Object.keys(config.policy.projects), bots: Object.keys(config.policy.bots ?? {}),
      };
      const current = await orca.host.call('workspace.readContext');
      const row = current?.workspaceId ? localRow(await orca.host.call('workspace.list'), current.workspaceId) : null;
      if (!row) return { ...all, notice: '没有可验证的本机工作区（不读取远程路径）' };
      const binding = own(config.device.orca, row.id) ? config.device.orca[row.id] : null;
      if (!input?.action || input.action === 'registry') return { ...all, binding, workspaceId: row.id };
      requireThat(['preview', 'doctor', 'diff', 'local-command'].includes(input.action) && engines.includes(input.engine), '未知面板操作');
      const context = { project: input.project || binding?.project, bot: input.bot || binding?.bot, engine: input.engine, workspace: row.path,
        role: input.role || binding?.role || 'default' };
      const view = ['doctor', 'local-command'].includes(input.action) ? doctor(config.policy, config.device, context) : prepare(config.policy, config.device, context).view;
      let localCommand;
      if (input.action === 'local-command' && !view.issues.length) {
        requireThat(view.native?.status === 'candidate', '仅本机原生候选可以生成显式启动命令');
        const event = { agent: context.engine, command: context.engine, env: {} };
        localCommand = launchCommand(event, trustedNode(await orca.settings.get('nodePath')), config, context, { native: true, expect: view.digest });
      }
      return { ...all, binding, workspaceId: row.id, view, localCommand, diff: input.action === 'diff' ? compare(null, view) : null };
    } catch (error) { return { launchEnabled, error: error instanceof AcmError ? error.message : '无法读取本机工作区或配置' }; }
  });
}