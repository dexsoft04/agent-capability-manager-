import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'

void test('panel previews the chosen role and offers a working stop control', async () => {
  const requests: any[] = []
  let host: any
  host = mockHost({ capabilities: ['workspace:read', 'settings:own'], settings: { launchEnabled: true }, requests: {
    'acm.inspect': (input: any) => {
      requests.push(input)
      const base = { launchEnabled: host.data().settings.launchEnabled, registry: [], hooks: [], instructions: [],
        projects: ['mcbeam'], roles: ['default', 'reviewer'], workspaceId: 'fixture',
        acmProfiles: [{ id: 'review-env', roles: ['reviewer'], defaultRole: 'reviewer' }] }
      if (input.action === 'registry') return base
      return { ...base, view: { context: input, items: [{ id: 'gameplay-e2e-testing', mode: 'explicit', origin: 'project' }],
        digest: 'fixture', issues: [], limitations: [], pollution: [], hooks: [], instructions: [] } }
    },
  } })
  const view = await mount(panel, { host })
  try {
    assert.ok(view.find({ text: 'Agent 能力管理' }))
    await view.select({ label: '任务角色' }, 'reviewer')
    await view.press({ text: '预览' })
    assert.equal(requests.at(-1)?.role, 'reviewer')
    assert.ok(view.find({ text: 'gameplay-e2e-testing · 显式 · project' }))
    await view.select({ label: '引擎' }, 'codex')
    await view.select({ label: 'ACM Profile（仅新启动）' }, 'review-env')
    await view.press({ text: '预览' })
    assert.equal(requests.at(-1)?.acmProfile, 'review-env')
    assert.equal(requests.at(-1)?.project, undefined)
    assert.equal(requests.at(-1)?.role, 'reviewer')
    await view.select({ label: 'ACM Profile（仅新启动）' }, '@shared')
    await view.press({ text: '预览' })
    assert.equal(requests.at(-1)?.acmProfile, undefined)
    assert.equal(requests.at(-1)?.selection, 'shared')
    await view.select({ label: 'ACM Profile（仅新启动）' }, '@mapping')
    await view.press({ text: '预览' })
    assert.equal(requests.at(-1)?.selection, 'mapping')
    await view.press({ text: '关闭接管' })
    assert.equal(host.data().settings.launchEnabled, false)
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
    assert.deepEqual(view.refusals, [])
  } finally { await view.unmount() }
})
