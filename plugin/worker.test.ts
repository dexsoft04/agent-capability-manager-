import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mockHost, mountWorker, test } from 'orca/testing'
import * as worker from './worker.mjs'
import { encodeToml } from '../core/config.mjs'
import { demo } from '../scripts/demo.mjs'
import { nativeFixture, put } from '../scripts/native-fixture.mjs'

async function scenario(fn: (f: any) => Promise<void>, { enabled = true, hostId = 'local', truncated = false, native = false, codex = false } = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-orca-hooks-'))
  try {
    const f = codex ? nativeFixture(temp) : demo(temp)
    if (codex) {
      const stub = put(path.join(temp, 'codex-stub.mjs'), `
        if (process.argv[2] === '--version') console.log('codex-cli 0.178.0');
        else console.log(JSON.stringify({ argv: process.argv.slice(2), home: process.env.HOME, cwd: process.cwd() }));`)
      f.config.engines.codex = { executable: process.execPath, nodeEntry: stub }
    }
    const workspace = f.workspaces.demogame[0]
    f.config.orca.example = { workspace, project: 'demogame', engines: ['pi', 'dsh', 'codex'], role: 'reviewer' }
    if (native) {
      const stub = path.join(temp, 'version-stub.mjs')
      const root = path.join(temp, 'native-pi')
      fs.mkdirSync(root)
      fs.writeFileSync(stub, `console.log('1.10.0')`)
      f.config.engines.pi = { executable: process.execPath, nodeEntry: stub }
      f.config.native = { demogame: { pi: { root } } }
      fs.writeFileSync(f.policyPath, encodeToml({ version: 1, registry: {}, projects: { demogame: {}, demonotes: {}, film: {} },
        roles: ['reviewer'] }))
      // The narrowed synthetic policy does not register the demo's instruction approvals.
      delete f.config.instructionApprovals
    }
    fs.writeFileSync(f.devicePath, encodeToml(f.config))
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
  assert.match(decision.event.command, /'--role' 'reviewer'.*'--' 'pi'/)
  assert.deepEqual(decision.event.env, {})
  for (const command of ['pi --skill /outside', 'pi; echo outside', 'pi --session previous', ' pi', 'PI', 'bash -c pi']) {
    assert.equal((await fire({ command })).kind, 'deny')
  }
  assert.equal((await fire({ env: { NODE_OPTIONS: 'fixture' } })).kind, 'deny')
  assert.equal((await fire({ workspaceKind: 'folder' })).kind, 'deny')
  assert.equal((await fire({ command: 'dsh', agent: 'dsh' })).kind, 'deny')
}))

void test('Codex hook uses the ordinary CLI command and preserves independently chosen -p', () => scenario(async ({ fire, event }) => {
  if (process.platform === 'win32' || process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) return
  const ordinary = await fire({ agent: 'codex', command: 'codex' })
  assert.equal(ordinary.kind, 'continue')
  assert.match(ordinary.event.command, /'--role' 'reviewer'.*'--' 'codex'/)
  assert.doesNotMatch(ordinary.event.command, /--native|--auth|--profile|NODE_OPTIONS|CODEX_HOME/)
  const named = await fire({ agent: 'codex', command: 'codex -p personal' })
  assert.equal(named.kind, 'continue')
  assert.equal(named.event.command, `${ordinary.event.command} '-p' 'personal'`)
  const custom = { ...event, agent: 'codex', command: 'codex resume --last', env: { CODEX_HOME: 'external-transport' } }
  assert.deepEqual(await fire(custom), { kind: 'continue', event: custom })
}))

void test('Orca-produced Codex argv and standalone CLI produce the same selection and cleanup', async () => {
  if (process.platform !== 'linux' || process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) return
  await scenario(async ({ fire, ambient, codex, policyPath, devicePath, work }) => {
    put(path.join(codex, 'independent.config.toml'), 'model_reasoning_effort="low"\n')
    const cli = fileURLToPath(new URL('../bin/acm.mjs', import.meta.url))
    const opts = { env: ambient('codex'), encoding: 'utf8' as const, timeout: 6000 }
    for (const profile of [undefined, 'independent']) {
      const result = await fire({ agent: 'codex', command: profile ? `codex -p ${profile}` : 'codex' })
      assert.equal(result.kind, 'continue')
      const integrated = spawnSync('/bin/sh', ['-c', result.event.command], opts)
      const direct = spawnSync(process.execPath, [cli, '--policy', policyPath, '--device', devicePath, '--project', 'demogame',
        '--workspace', work, '--role', 'reviewer', '--', 'codex', ...(profile ? ['-p', profile] : [])], opts)
      assert.equal(integrated.status, 0, integrated.stderr)
      assert.equal(direct.status, 0, direct.stderr)
      assert.deepEqual(JSON.parse(integrated.stdout), JSON.parse(direct.stdout))
    }
    assert.ok(fs.readdirSync(ambient('codex').TMPDIR).filter((n: string) => n.startsWith('acm-sessions-'))
      .every((n: string) => fs.readdirSync(path.join(ambient('codex').TMPDIR, n)).length === 0))
  }, { codex: true })
})

void test('Orca accepts workspace-independent v2 envs and keeps native -p separate', async () => {
  if (process.platform !== 'linux' || process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) return
  await scenario(async ({ child, row, fire, ambient, codex, policyPath, devicePath, config, work }) => {
    const folder = path.join(path.dirname(policyPath), 'profiles')
    fs.mkdirSync(folder, { mode: 0o700 })
    fs.writeFileSync(policyPath, 'version=2\n', { mode: 0o600 })
    fs.writeFileSync(path.join(folder, 'writing.toml'), '', { mode: 0o600 })
    fs.copyFileSync(path.join(folder, 'writing.toml'), path.join(folder, 'secondary.toml'))
    fs.writeFileSync(path.join(folder, 'broken.toml'), '[sets]\nbad=true\n')
    const plain = { version: 1, platform: 'linux', allowedWorkspaces: [work], acmProfiles: { writing: [work], secondary: [config.workspaces.demonotes[0]] }, engines: config.engines,
      orca: { [row.id]: { workspace: work, acmProfile: 'writing', engines: ['codex'] } } }
    fs.writeFileSync(devicePath, encodeToml(plain))
    const mapped = await fire({ agent: 'codex', command: 'codex' })
    assert.match(mapped.event.command, /'--env' 'writing'.*'--' 'codex'/)
    assert.doesNotMatch(mapped.event.command, /--bot|--project/)
    fs.writeFileSync(devicePath, encodeToml({ ...plain, orca: { [row.id]: { workspace: work, acmProfile: 'secondary', engines: ['codex'] } } }))
    assert.match((await fire({ agent: 'codex', command: 'codex' })).event.command, /'--env' 'secondary'/)
    fs.writeFileSync(devicePath, encodeToml({ ...plain, orca: { [row.id]: { workspace: work, acmProfile: 'missing', engines: ['codex'] } } }))
    assert.equal((await fire({ agent: 'codex', command: 'codex' })).kind, 'deny')
    fs.writeFileSync(devicePath, encodeToml(plain))
    put(path.join(codex, 'independent.config.toml'), 'model_reasoning_effort="low"\n')
    const registry = await child.request('acm.inspect', { action: 'registry' }) as any
    assert.equal(registry.workspaceId, row.id)
    assert.deepEqual(registry.acmProfiles.map((p: any) => p.id), ['secondary', 'writing'])
    assert.deepEqual(registry.profileErrors, [{ file: 'broken.toml', code: 'ASSEMBLY_CONFIG' }])
    const denied = await child.request('acm.inspect', { action: 'preview', engine: 'codex', acmProfile: 'missing' }) as any
    assert.equal(denied.error, 'ACM env does not exist: missing.')
    const former = { HOME: process.env.HOME, CODEX_HOME: process.env.CODEX_HOME }
    const env = ambient('codex')
    const tempSpec = [policyPath, devicePath] as const
    let panel: any, shared: any, mappedPanel: any
    try {
      process.env.HOME = env.HOME
      delete process.env.CODEX_HOME
      panel = await child.request('acm.inspect', { action: 'local-command', engine: 'codex', acmProfile: 'writing', codexProfile: 'independent' }) as any
      shared = await child.request('acm.inspect', { action: 'local-command', engine: 'codex', selection: 'shared', codexProfile: 'independent' }) as any
      mappedPanel = await child.request('acm.inspect', { action: 'preview', engine: 'codex', selection: 'mapping', codexProfile: 'independent' }) as any
    } finally {
      for (const [key, value] of Object.entries(former)) if (value === undefined) delete process.env[key]; else process.env[key] = value
    }
    assert.ok(panel.localCommand, JSON.stringify(panel.error || panel.view?.issues))
    assert.match(panel.localCommand, /'--env' 'writing'.*'--' 'codex' '-p' 'independent'/)
    assert.doesNotMatch(panel.localCommand, /'--project'/)
    assert.ok(shared.localCommand, JSON.stringify(shared.error || shared.view?.issues))
    assert.doesNotMatch(shared.localCommand, /'--env'/)
    assert.equal(shared.view.context.acmProfile, undefined)
    assert.notEqual(shared.view.digest, panel.view.digest)
    assert.equal(mappedPanel.view.digest, panel.view.digest)
    const cli = fileURLToPath(new URL('../bin/acm.mjs', import.meta.url))
    const direct = spawnSync(process.execPath, [cli, 'preview', '--json', '--policy', tempSpec[0], '--device', tempSpec[1],
      '--env', 'writing', '--engine', 'codex', '--workspace', work, '-p', 'independent'],
    { env, encoding: 'utf8', timeout: 6000 })
    assert.equal(direct.status, 0, direct.stderr || direct.stdout)
    assert.equal(panel.view.digest, JSON.parse(direct.stdout).digest)
  }, { codex: true })
})

void test('Codex when disabled never rewrites a user-selected profile', () => scenario(async ({ fire, event }) => {
  const optional = { ...event, agent: 'codex', command: 'codex --profile=personal' }
  assert.deepEqual(await fire(optional), { kind: 'continue', event: optional })
}, { enabled: false }))

void test('registered ID with path drift refuses; WSL-shaped workspaces remain untouched', () => scenario(async ({ host, row, workspaces, event, fire }) => {
  if (process.platform === 'win32' || process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) return
  host.respond('workspace.list', { workspaces: [{ ...row, path: workspaces.demonotes[0] }], truncated: false })
  assert.equal((await fire()).kind, 'deny')
  host.respond('workspace.list', { workspaces: [{ ...row, path: '//wsl.localhost/Ubuntu/work' }], truncated: false })
  assert.deepEqual(await fire(), { kind: 'continue', event })
}))

void test('actual worker request returns registry, binding and role-specific preview', () => scenario(async ({ child }) => {
  const registry = await child.request('acm.inspect', { action: 'registry' }) as any
  assert.ok(registry.registry.some((skill: any) => skill.id === 'fixture-game-check'))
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
  assert.match(result.localCommand, /'--native' '--expect' '[a-f0-9]{64}' '--' 'pi'$/)
  assert.doesNotMatch(result.localCommand, /NODE_OPTIONS|--auth/)
}, { native: true }))
