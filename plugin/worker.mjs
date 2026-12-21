import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AcmError, defaultDevicePath, defaultPolicyPath, engines, isId, isLocalPath, loadPolicy, own, readUserConfig, rejectLegacyBot, requireThat, validateDevice } from '../core/config.mjs';
import { codexProfileOption, isCodexProfile } from '../core/adapters.mjs';
import { availableAcmProfiles, canonicalDirectory, compare, doctor, prepare, requireTrustedConfiguration, verifyPolicyRoot, workspaceForSelection } from '../core/plan.mjs';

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
function orcaBinding(device, workspaceId) {
  if (workspaceId === undefined || !own(device.orca, workspaceId)) return null;
  const binding = device.orca[workspaceId];
  rejectLegacyBot(binding, 'Orca 工作区映射');
  requireThat(binding && typeof binding === 'object' && !Array.isArray(binding) &&
    Object.keys(binding).every(key => ['workspace', 'project', 'acmProfile', 'engines', 'role'].includes(key)) &&
    isLocalPath(binding.workspace, process.platform) && !(own(binding, 'project') && own(binding, 'acmProfile')) &&
    (!own(binding, 'project') || isId(binding.project)) && (!own(binding, 'acmProfile') || isId(binding.acmProfile)) &&
    Array.isArray(binding.engines) && binding.engines.length > 0 && new Set(binding.engines).size === binding.engines.length &&
    binding.engines.every(engine => engines.includes(engine)) &&
    (!own(binding, 'role') || isId(binding.role)), 'Orca 工作区映射无效');
  return binding;
}
async function configuration(orca, { profile, allProfiles = false, workspaceId, engine, useMapping = true } = {}) {
  const [policyInput, deviceInput] = await Promise.all([orca.settings.get('policyPath'), orca.settings.get('devicePath')]);
  const policyPath = policyInput || defaultPolicyPath();
  const devicePath = deviceInput || defaultDevicePath(policyPath, { explicit: Boolean(policyInput) });
  requireThat(isLocalPath(policyPath, process.platform) && isLocalPath(devicePath, process.platform), '请在 Orca 插件设置中配置策略和设备 TOML 绝对路径');
  const deviceConfig = readUserConfig(devicePath, 'device');
  const binding = orcaBinding(deviceConfig, workspaceId);
  const mapped = useMapping && binding?.engines.includes(engine) ? binding.acmProfile : undefined;
  const physicalPolicy = verifyPolicyRoot(policyPath, devicePath, deviceConfig);
  const { policy, profileFiles, profileErrors } = loadPolicy(physicalPolicy, { profile: profile ?? mapped, allProfiles, listInvalid: allProfiles });
  const device = validateDevice(deviceConfig, policy, { platform: process.platform });
  return { policyPath, devicePath, policy, device, profileFiles, profileErrors, binding, configRoot: path.dirname(physicalPolicy) };
}
function bindingFor({ binding, device, policy }, row, engine, kind = row.kind) {
  if (!binding?.engines.includes(engine)) return null;
  requireThat(row.kind === kind, 'Orca 工作区类型不一致');
  const selection = { ...(binding.acmProfile ? { acmProfile: binding.acmProfile } : { project: binding.project }), engine,
    ...(binding.role ? { role: binding.role } : {}), workspace: binding.workspace };
  if (binding.acmProfile) requireThat(own(policy.acmProfiles, binding.acmProfile), 'Orca 映射的 ACM Profile 不存在');
  const registered = workspaceForSelection(device, selection, policy);
  const actual = canonicalDirectory(row.path, 'Orca 工作区');
  requireThat(path.relative(registered, actual) === '', 'Orca 工作区真实路径和绑定不一致；未接管');
  return { ...selection, workspace: actual };
}
// Recognize a bare Codex command and one safe, explicit engine option only. This is not a shell parser.
function codexEvent(command) {
  if (command === 'codex') return {};
  const [name, option, value, ...tail] = typeof command === 'string' ? command.split(/ +/) : [];
  if (name !== 'codex' || !option || tail.length) return null;
  const match = codexProfileOption(option);
  if (!match || (value !== undefined && (match[1] !== undefined || match[2] !== undefined))) return null;
  const codexProfile = match[1] ?? match[2] ?? value;
  return isCodexProfile(codexProfile) ? { codexProfile, argv: value === undefined ? [option] : [option, value] } : null;
}
export function launchCommand(event, node, paths, selection, { auth = false, native = false, expect } = {}) {
  rejectLegacyBot(selection, 'Orca 启动选择参数');
  const recognized = selection.engine === 'codex' ? codexEvent(event.command) : event.command === selection.engine ? {} : null;
  requireThat(recognized && selection.engine === event.agent, '启动命令或参数未经验证，不接入 ACM');
  const codexProfile = selection.codexProfile ?? recognized.codexProfile;
  requireThat((!codexProfile || (selection.engine === 'codex' && isCodexProfile(codexProfile))) &&
    (!recognized.codexProfile || recognized.codexProfile === codexProfile), '可选 Codex 引擎配置与启动事件不一致');
  requireThat(event.env && typeof event.env === 'object' && !Array.isArray(event.env) && Object.keys(event.env).length === 0,
    '附带启动环境的命令未经过兼容验证');
  const engineArgs = recognized.argv ?? (codexProfile ? ['-p', codexProfile] : []);
  const args = [node, cli, '--policy', paths.policyPath, '--device', paths.devicePath,
    ...(selection.acmProfile ? ['--profile', selection.acmProfile] : selection.project ? ['--project', selection.project] : []),
    '--workspace', selection.workspace, ...(selection.role ? ['--role', selection.role] : []),
    ...(auth ? ['--auth'] : []), ...(native ? ['--native'] : []), ...(expect ? ['--expect', expect] : []), '--', selection.engine, ...engineArgs];
  requireThat(args.every((item) => typeof item === 'string' && !/[\x00-\x1f\x7f]/.test(item)), '控制字符不能出现在启动参数中');
  return `${selection.engine === 'codex' || native ? '' : 'NODE_OPTIONS= NODE_PATH= '}${args.map(quoted).join(' ')}`;
}

export default function activate(orca) {
  orca.hooks.on('agent.launch.before', async (event, next) => {
    // Null/unknown hosts and Windows drive paths can be WSL, per Orca's authoring guide. Fail safe by not injecting.
    if (process.platform === 'win32' || process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP || !event.workspaceId || !engines.includes(event.agent)) return;
    // Leave unrelated native transports, flags and restart/resume entirely alone, even if ACM config is broken.
    if (event.agent === 'codex' && (!codexEvent(event.command) || !event.env || typeof event.env !== 'object' ||
      Array.isArray(event.env) || Object.keys(event.env).length)) return;
    const deadline = performance.now() + budgetMs;
    try {
      if (await withDeadline(orca.settings.get('launchEnabled'), deadline) !== true) return;
    } catch { return; }
    let row;
    try { row = localRow(await withDeadline(orca.host.call('workspace.list'), deadline), event.workspaceId); } catch { return; }
    if (!row) return;
    try {
      const config = await withDeadline(configuration(orca, { workspaceId: row.id, engine: event.agent }), deadline);
      const context = bindingFor(config, row, event.agent, event.workspaceKind);
      if (!context) return;
      // The Pi pilot stays explicit-only. Codex accepts exactly the ordinary bare event.
      if (context.engine === 'pi' && config.device.native?.[context.project]?.pi) return;
      requireThat(context.engine === 'codex' || context.engine === 'pi', '当前引擎只能在独立终端显式接受限制，不接入 Orca 启动');
      requireTrustedConfiguration(config.device, config.policyPath, config.devicePath, ...config.profileFiles);
      const [nodePath, auth] = await withDeadline(Promise.all([orca.settings.get('nodePath'), orca.settings.get('inheritAuth')]), deadline);
      const command = launchCommand(event, trustedNode(nodePath), config, context, { auth: context.engine !== 'codex' && auth === true });
      requireThat(performance.now() < deadline, 'Orca 启动校验超时；未接管');
      return next({ ...event, command });
    } catch (error) {
      return { deny: error instanceof AcmError ? error.message : 'ACM 无法验证本地配置或启动路径；未运行引擎' };
    }
  });

  orca.panels.handle('acm.inspect', async (input) => {
    const launchEnabled = await orca.settings.get('launchEnabled') === true;
    try {
      rejectLegacyBot(input, 'Orca 面板选择参数');
      const registry = !input?.action || input.action === 'registry';
      const current = await orca.host.call('workspace.readContext');
      const row = current?.workspaceId ? localRow(await orca.host.call('workspace.list'), current.workspaceId) : null;
      const intent = input?.selection ?? (input?.acmProfile ? 'profile' : input?.project ? 'project' : 'mapping');
      requireThat(registry || (['shared', 'mapping', 'profile', 'project'].includes(intent) &&
        (intent === 'profile' ? isId(input.acmProfile) : !input.acmProfile) &&
        (intent === 'project' ? isId(input.project) : !input.project)), '面板选择意图与参数不一致');
      const config = await configuration(orca, { profile: !registry && intent === 'profile' ? input.acmProfile : undefined,
        allProfiles: registry, workspaceId: row?.id, engine: input?.engine, useMapping: !registry && intent === 'mapping' });
      const all = { launchEnabled,
        registry: Object.entries(config.policy.registry ?? {}).map(([id, entry]) => ({ id, description: entry.description, source: entry.source })),
        hooks: Object.entries(config.policy.hooks ?? {}).map(([id, hook]) => ({ id, surface: hook.surface, event: hook.event, required: hook.required })),
        tools: Object.keys(config.policy.tools ?? {}), instructions: Object.keys(config.policy.instructions ?? {}), roles: config.policy.roles?.length ? [...new Set(['default', ...config.policy.roles])] : [],
        projects: Object.keys(config.policy.projects ?? {}),
        profileErrors: config.profileErrors ?? [],
      };
      if (!row) return { ...all, notice: '没有可验证的本机工作区（不读取远程路径）' };
      const { binding } = config;
      const acmProfiles = availableAcmProfiles(config.policy, config.device, row.path);
      if (!input?.action || input.action === 'registry') return { ...all, binding, acmProfiles, workspaceId: row.id };
      requireThat(['preview', 'doctor', 'diff', 'local-command'].includes(input.action) && engines.includes(input.engine), '未知面板操作');
      if (input.codexProfile) requireThat(input.engine === 'codex' && isCodexProfile(input.codexProfile), '可选 Codex 引擎配置名无效');
      requireThat(!input.acmProfile || !input.project, 'ACM Profile 不能同时指定项目');
      const mapped = intent === 'mapping' ? bindingFor(config, row, input.engine) : null;
      const context = { project: input.project || mapped?.project, acmProfile: input.acmProfile || mapped?.acmProfile,
        engine: input.engine, workspace: row.path, role: input.role || mapped?.role, codexProfile: input.codexProfile || undefined };
      requireTrustedConfiguration(config.device, config.policyPath, config.devicePath, ...config.profileFiles);
      const planOptions = { configRoot: config.configRoot };
      const view = ['doctor', 'local-command'].includes(input.action) ? doctor(config.policy, config.device, context, planOptions) :
        prepare(config.policy, config.device, context, planOptions).view;
      let localCommand;
      if (input.action === 'local-command' && !view.issues.length) {
        requireThat(view.native?.status === 'candidate', '仅本机原生候选可以生成显式启动命令');
        const event = { agent: context.engine, command: context.engine, env: {} };
        localCommand = launchCommand(event, trustedNode(await orca.settings.get('nodePath')), config, context, { native: context.engine === 'pi', expect: view.digest });
      }
      return { ...all, binding, acmProfiles, workspaceId: row.id, view, localCommand, diff: input.action === 'diff' ? compare(null, view) : null };
    } catch (error) { return { launchEnabled, error: error instanceof AcmError ? error.message : '无法读取本机工作区或配置' }; }
  });
}
