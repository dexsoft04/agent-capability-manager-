import { atom, Badge, Button, CodeView, Heading, on, plugin, read, Row, Select, set, settings, Stack, Text } from 'orca'

const result = atom<any>(null)
const project = atom('')
const bot = atom('')
const engine = atom('pi')
const role = atom('default')
const working = atom(false)
let generation = 0

async function inspect(action = 'registry') {
  const request = ++generation
  set(working, true)
  try {
    const next = await plugin.request('acm.inspect', { action, project: read(project), bot: read(bot), engine: read(engine), role: read(role) }) as any
    if (request === generation) {
      set(result, next)
      if (action === 'registry') {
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
  ctx.subscriptions.push(on('workspace.changed', () => { void inspect() }))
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
  return <Stack gap="md">
    <Row justify="between"><Heading>Agent 能力管理</Heading><Badge>{data?.launchEnabled ? '接管已开启' : '只读预览'}</Badge></Row>
    <Text muted>只接管明确登记的本机 Codex / Pi 无参数启动；对 SSH、WSL、Windows、未确认来源及恢复会话不注入路径。声明的 Hook 不会执行。</Text>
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
      <CodeView label="注册表（出于显示限制可能截断）" code={code({ skills: data.registry, instructions: data.instructions, hooks: data.hooks })} wrap />
    </> : null}
    {data?.workspaceId ? <Stack gap="sm">
      <Select label="项目" value={read(project)} options={choices(data.projects)} onChange={(value) => set(project, value)} />
      <Select label="Bot 策略" value={read(bot)} options={choices(data.bots)} onChange={(value) => set(bot, value)} />
      <Select label="任务角色" value={read(role)} options={choices(data.roles)} onChange={(value) => set(role, value)} />
      <Select label="引擎" value={read(engine)} options={choices(['codex', 'pi', 'claude', 'dsh'])} onChange={(value) => set(engine, value)} />
      <Row gap="xs">
        <Button disabled={busy} onPress={() => inspect('preview')}>预览</Button>
        <Button disabled={busy} onPress={() => inspect('doctor')}>诊断</Button>
        <Button disabled={busy} onPress={() => inspect('diff')}>对比空会话</Button>
      </Row>
    </Stack> : null}
    {current ? <Stack gap="sm">
      <Heading level={2}>会话计划 · {current.context.project} / {current.context.bot} / {current.context.engine}</Heading>
      {current.items.slice(0, 40).map((item: any) => <Text key={item.id}>{item.id} · {labels[item.mode]} · {item.origin}</Text>)}
      <CodeView label="诊断、发现源、Hook 和计划摘要" code={code({ digest: current.digest, issues: current.issues,
        limitations: current.limitations, discovery: current.pollution, engine: current.engine, official: current.official, instructions: current.instructions, hooks: current.hooks, diff: data.diff })} wrap />
    </Stack> : null}
    {busy ? <Text muted>正在读取本机状态…</Text> : null}
  </Stack>
}