import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { mockHost, mountWorker, test } from 'orca/testing'
import * as worker from './worker.mjs'
import { demo } from '../scripts/demo.mjs'

async function scenario(fn: (f: any) => Promise<void>, { enabled = true, hostId = 'local', truncated = false, native = false } = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-orca-hooks-'))
  try {
    const f = demo(temp)
    const workspace = f.workspaces.mcbeam[0]
    f.config.orca.example = { workspace, project: 'mcbeam', bot: 'orca-reviewer', engines: ['pi', 'dsh'], role: 'reviewer' }
    if (native) {
      const stub = path.join(temp, 'version-stub.mjs')
      const root = path.join(temp, 'native-pi')
      fs.mkdirSync(root)
      fs.writeFileSync(stub, `console.log('1.10.0')`)
      f.config.engines.pi = { executable: process.execPath, nodeEntry: stub }
      f.config.native = { mcbeam: { pi: { root } } }
      fs.writeFileSync(f.policyPath, JSON.stringify({ version: 1, registry: {}, projects: { mcbeam: {}, notebook: {}, film: {} },
        bots: { 'orca-reviewer': {} }, roles: ['reviewer'] }))
      // The narrowed synthetic policy does not register the demo's instruction approvals.
      delete f.config.instructionApprovals
    }
    fs.writeFileSync(f.devicePath, JSON.stringify(f.config))
    const settings = { policyPath: f.policyPath, devicePath: f.devicePath, nodePath: process.execPath, launchEnabled: enabled }
    const row = { id: 'example', kind: 'worktree', name: 'fixture', path: workspace, hostId, branch: 'test' }
    const list = { workspaces: [row], truncated }
    const host = mockHost({ settings, capabilities: ['workspace:read', 'settings:own'], results: {
      'workspace.list': list,
      'workspace.readContext': { workspaceId: row.id, displayName: 'fixture', branch: 'test', terminals: [] },
    } })
    const child = await mountWorker(worker, { host, hooks: ['agent.launch.before'] })
    try {
      const event = { agent: 'pi', workspaceId: row.id, workspaceKind: 'worktree' as const, command: 'pi', env: {} }
      await fn({ ...f, host, row, event, child, fire: (changes = {}) => child.hooks.fire('agent.launch.before', { ...event, ...changes }) })
      assert.deepEqual(child.refusals, [])
    } finally { await child.deactivate() }
  } finally { fs.rmSync(temp, { recursive: true, force: true }) }
}

void test('disabled is a no-op; no workspace or file lookup', () => scenario(async ({ fire, event, host }) => {
  assert.deepEqual(await fire(), { kind: 'continue', event })
  assert.equal(host.callsOf('workspace.list').length, 0)
}, { enabled: false }))

void test('SSH and runtime paths are not injected, even with matching workspace IDs', async () => {
  for (const hostId of ['ssh:example', 'runtime:wsl', null as any]) await scenario(async ({ fire, event }) => {
    assert.deepEqual(await fire(), { kind: 'continue', event })
  }, { hostId })
})

void test('a full/truncated lookup and null sessions remain unmanaged', () => scenario(async ({ fire, event }) => {
  assert.deepEqual(await fire(), { kind: 'continue', event })
  assert.deepEqual(await fire({ workspaceId: null }), { kind: 'continue', event: { ...event, workspaceId: null } })
}, { truncated: true }))

void test('local match rewrites only exact bare argv, preserving the selected role', () => scenario(async ({ fire, event }) => {
  const decision = await fire()
  if (process.platform === 'win32' || process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) return assert.deepEqual(decision, { kind: 'continue', event })
  assert.equal(decision.kind, 'continue')
  assert.match(decision.event.command, /'run'.*'--role' 'reviewer'/)
  assert.deepEqual(decision.event.env, {})
  for (const command of ['pi --skill /outside', 'pi; echo outside', 'pi --session previous', ' pi', 'PI', 'bash -c pi']) {
    assert.equal((await fire({ command })).kind, 'deny')
  }
  assert.equal((await fire({ env: { NODE_OPTIONS: 'fixture' } })).kind, 'deny')
  assert.equal((await fire({ workspaceKind: 'folder' })).kind, 'deny')
  assert.equal((await fire({ command: 'dsh', agent: 'dsh' })).kind, 'deny')
}))

void test('registered ID with path drift refuses; WSL-shaped workspaces remain untouched', () => scenario(async ({ host, row, workspaces, event, fire }) => {
  if (process.platform === 'win32' || process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) return
  host.respond('workspace.list', { workspaces: [{ ...row, path: workspaces.notebook[0] }], truncated: false })
  assert.equal((await fire()).kind, 'deny')
  host.respond('workspace.list', { workspaces: [{ ...row, path: '//wsl.localhost/Ubuntu/work' }], truncated: false })
  assert.deepEqual(await fire(), { kind: 'continue', event })
}))

void test('actual worker request returns registry, binding and role-specific preview', () => scenario(async ({ child }) => {
  const registry = await child.request('acm.inspect', { action: 'registry' }) as any
  assert.ok(registry.registry.some((skill: any) => skill.id === 'gameplay-e2e-testing'))
  assert.equal(registry.binding.role, 'reviewer')
  const plan = await child.request('acm.inspect', { action: 'preview', engine: 'pi' }) as any
  assert.equal(plan.view.context.role, 'reviewer')
  assert.ok(plan.view.instructions.fragments.some((f: any) => f.id === 'reviewer'))
}))

void test('native overlay is explicit in the local panel, never an automatic launch rewrite', () => scenario(async ({ child, event, fire }) => {
  assert.deepEqual(await fire(), { kind: 'continue', event })
  if (process.platform !== 'linux' || process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) return
  const result = await child.request('acm.inspect', { action: 'local-command', engine: 'pi' }) as any
  assert.equal(result.view.native.status, 'candidate')
  assert.deepEqual(result.view.issues, [])
  assert.match(result.localCommand, /'--native' '--expect' '[a-f0-9]{64}'$/)
  assert.doesNotMatch(result.localCommand, /NODE_OPTIONS|--auth/)
}, { native: true }))