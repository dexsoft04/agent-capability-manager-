import { atom, Badge, Button, CodeView, Heading, Input, on, plugin, read, Row, Select, set, settings, Stack, Text } from 'orca'

const result = atom<any>(null)
const project = atom('')
const bot = atom('')
const engine = atom('pi')
const role = atom('default')
const codexProfile = atom('')
const acmProfile = atom('')
const profileOptions = atom<{ id: string; roles: string[]; defaultRole: string }[]>([])
const working = atom(false)
let generation = 0

async function inspect(action = 'registry') {
  const request = ++generation
  set(working, true)
  try {
    const name = read(engine) === 'codex' && action !== 'registry' ? read(acmProfile) : ''
    const next = await plugin.request('acm.inspect', { action, ...(name ? { acmProfile: name } : { project: read(project) }),
      bot: read(bot), engine: read(engine), role: read(role), ...(read(engine) === 'codex' && read(codexProfile) ? { codexProfile: read(codexProfile) } : {}) }) as any
    if (request === generation) {
      set(result, next)
      if (action === 'registry') {
        set(profileOptions, next.acmProfiles ?? [])
        if (!next.acmProfiles?.some((option: { id: string }) => option.id === read(acmProfile))) set(acmProfile, '')
        set(project, next.binding?.project || (next.projects?.includes(read(project)) ? read(project) : next.projects?.[0]) || '')
        set(bot, next.binding?.bot || (next.bots?.includes(read(bot)) ? read(bot) : next.bots?.[0]) || '')
        if (next.binding?.role) set(role, next.binding.role)
        if (next.binding?.engines?.length && !next.binding.engines.includes(read(engine))) set(engine, next.binding.engines[0])
      }
    }
  } catch {
    if (request === generation) set(result, { error: '工作器不可用。请检查插件权限或重新打开面板。' })
  } finally { if (request === generation) set(working, false) }
}

export function setup(ctx: any) {
  void inspect()
  ctx.subscriptions.push(on('workspace.changed', () => { set(codexProfile, ''); set(acmProfile, ''); void inspect() }))
}

const choices = (values: string[] = []) => values.map((value) => ({ value, label: value }))
const labels: Record<string, string> = { universal: '通用', explicit: '显式', disabled: '禁用' }
const code = (obj: any) => {
  const text = JSON.stringify(obj, null, 2)
  return text.length <= 14000 ? text : `${text.slice(0, 14000)}\n… 请在 CLI 查看完整结果`
}
export default function Panel() {
  const data = read(result)
  const current = data?.view
  const busy = read(working)
  const profiles = read(profileOptions)
  const activeProfile = profiles.find(row => row.id === read(acmProfile))
  return <Stack gap="md">
    <Row justify="between"><Heading>Agent 能力管理</Heading><Badge>{data?.launchEnabled ? '接管已开启' : '只读预览'}</Badge></Row>
    <Text muted>本机命令可先审阅再运行。Codex 使用普通账号配置；仅已绑定的简单启动可接入，其他原生参数/环境留给 Orca。远端、WSL、Windows 和恢复会话不接入。</Text>
    {data?.error ? <Text tone="danger">{data.error}</Text> : null}
    {data?.notice ? <Text muted>{data.notice}</Text> : null}
    {data?.workspaceId ? <Text>工作区 ID：{data.workspaceId}{data.binding ? '（已绑定）' : '（未绑定）'}</Text> : null}
    <Row gap="sm">
      <Button disabled={busy} onPress={() => inspect()}>刷新</Button>
      {data?.launchEnabled ? <Button disabled={busy} variant="outline" onPress={async () => {
        try { await settings.set('launchEnabled', false); await inspect() }
        catch { set(result, { ...read(result), error: '关闭失败，请在 Orca 插件设置中关闭。' }) }
      }}>关闭接管</Button> : null}
    </Row>
    {data?.registry ? <>
      <Heading level={2}>能力注册表</Heading>
      <CodeView label="注册表（出于显示限制可能截断）" code={code({ skills: data.registry, instructions: data.instructions, hooks: data.hooks, tools: data.tools })} wrap />
    </> : null}
    {data?.workspaceId ? <Stack gap="sm">
      {!activeProfile ? <Select label="项目" value={read(project)} options={choices(data.projects)} onChange={(value) => set(project, value)} /> : null}
      {read(engine) === 'codex' && profiles.length ? <Select label="ACM Profile（仅新启动）" value={activeProfile?.id ?? '@shared'}
        options={[{ value: '@shared', label: '使用共享配置' }, ...choices(profiles.map(({ id }) => id))]} onChange={(value) => {
          set(acmProfile, value === '@shared' ? '' : value); set(role, profiles.find(row => row.id === value)?.defaultRole ?? data.binding?.role ?? 'default')
        }} /> : null}
      <Select label="Bot 策略" value={read(bot)} options={choices(data.bots)} onChange={(value) => set(bot, value)} />
      <Select label="任务角色" value={read(role)} options={choices(activeProfile?.roles ?? data.roles)} onChange={(value) => set(role, value)} />
      <Select label="引擎" value={read(engine)} options={choices(['codex', 'pi', 'claude', 'dsh'])} onChange={(value) => { set(engine, value); if (value !== 'codex') set(acmProfile, '') }} />
      {read(engine) === 'codex' ? <Input label="Codex 引擎配置（可选）" placeholder="默认留空，与业务选择独立" value={read(codexProfile)} maxLength={64} onChange={(value) => set(codexProfile, value)} /> : null}
      <Row gap="xs">
        <Button disabled={busy} onPress={() => inspect('preview')}>预览</Button>
        <Button disabled={busy} onPress={() => inspect('doctor')}>诊断</Button>
        <Button disabled={busy} onPress={() => inspect('diff')}>对比空会话</Button>
        <Button disabled={busy} onPress={() => inspect('local-command')}>本机启动命令</Button>
      </Row>
    </Stack> : null}
    {data?.localCommand ? <CodeView label="审阅后在当前本机 Orca 终端执行（不会自动启动）" code={data.localCommand} wrap /> : null}
    {current ? <Stack gap="sm">
      <Heading level={2}>会话计划 · {current.context.acmProfile ?? current.context.project} / {current.context.bot} / {current.context.engine}</Heading>
      {current.native?.contract ? <Text>Codex 等价合同：{current.native.contract.id} · 技能核对 {current.native.contract.skillsStatus} · 迁移门槛 {current.native.contract.gate}</Text> : null}
      {current.items.slice(0, 40).map((item: any) => <Text key={item.id}>{item.id} · {labels[item.mode]} · {item.origin}</Text>)}
      <CodeView label="诊断、发现源、Hook 和计划摘要" code={code({ digest: current.digest, issues: current.issues,
        native: current.native, limitations: current.limitations, discovery: current.pollution, engine: current.engine, official: current.official, instructions: current.instructions, hooks: current.hooks, tools: current.tools, diff: data.diff })} wrap />
    </Stack> : null}
    {busy ? <Text muted>正在读取本机状态…</Text> : null}
  </Stack>
}