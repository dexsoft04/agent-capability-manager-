import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mockHost, mountWorker, test } from 'orca/testing'
import * as worker from './worker.mjs'
import { encodeToml } from '../core/config.mjs'

function put(file: string, content: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(file, content, { mode: 0o600 })
  return file
}

async function scenario(fn: (f: any) => Promise<void>, { enabled = true, hostId = 'local', truncated = false } = {}) {
  const temp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'acm-orca-hooks-'))
  try {
    const work = path.join(temp, 'workspace'), other = path.join(temp, 'other'), home = path.join(temp, 'home')
    const codex = path.join(home, '.codex')
    for (const dir of [work, other, codex]) fs.mkdirSync(dir, { recursive: true })
    put(path.join(codex, 'config.toml'), '')
    const policyPath = put(path.join(temp, 'acm/config.toml'), 'version = 2\n')
    put(path.join(temp, 'acm/profiles/review.toml'), '')
    const stub = put(path.join(temp, 'codex-stub.mjs'), `
      if (process.argv[2] === '--version') console.log('codex-cli 0.178.0');
      else console.log(JSON.stringify({ argv: process.argv.slice(2), home: process.env.HOME, cwd: process.cwd() }));`)
    const config = { version: 1, platform: process.platform, engines: { codex: { executable: process.execPath, nodeEntry: stub } },
      orca: { example: { workspace: work, acmProfile: 'review', engines: ['pi', 'codex', 'claude'] } } }
    const devicePath = put(path.join(temp, 'acm/device.toml'), encodeToml(config))
    const f = { policyPath, devicePath, work, other, codex, config,
      ambient: () => ({ HOME: home, PATH: process.env.PATH, TMPDIR: temp }) }
    const workspace = work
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

void test('stale workspace mappings expose only the managed engines', () => scenario(async ({ child, fire, event, config, devicePath }) => {
  config.orca.example.engines.unshift('dsh', 'opencode', 'hermes')
  fs.writeFileSync(devicePath, encodeToml(config))
  const registry = await child.request('acm.inspect', { action: 'registry' }) as any
  assert.deepEqual(registry.binding.engines, ['pi', 'codex', 'claude'])
  for (const agent of ['dsh', 'opencode', 'hermes']) {
    const external = { ...event, agent, command: agent + ' --version' }
    assert.deepEqual(await fire(external), { kind: 'continue', event: external })
    const result = await child.request('acm.inspect', { action: 'preview', engine: agent }) as any
    assert.match(result.error, /codex、pi 或 claude/)
    assert.equal(result.view, undefined)
  }
}))

void test('SSH and runtime paths are not injected, even with matching workspace IDs', async () => {
  for (const hostId of ['ssh:example', 'runtime:wsl', null as any]) await scenario(async ({ fire, event }) => {
    assert.deepEqual(await fire(), { kind: 'continue', event })
  }, { hostId })
})

void test('a full/truncated lookup and null sessions remain unmanaged', () => scenario(async ({ fire, event }) => {
  assert.deepEqual(await fire(), { kind: 'continue', event })
  assert.deepEqual(await fire({ workspaceId: null }), { kind: 'continue', event: { ...event, workspaceId: null } })
}, { truncated: true }))

void test('local launches forward native command arguments and environment', () => scenario(async ({ fire, event }) => {
  const decision = await fire()
  if (process.platform === 'win32' || process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) return assert.deepEqual(decision, { kind: 'continue', event })
  assert.equal(decision.kind, 'continue')
  assert.match(decision.event.command, /'--env' 'review'.*'--' pi$/)
  const command = 'pi --skill "/path with spaces" --session previous'
  const env = { NODE_OPTIONS: 'fixture' }
  const forwarded = await fire({ command, env, workspaceKind: 'folder' })
  assert.equal(forwarded.kind, 'continue')
  assert.ok(forwarded.event.command.endsWith(command))
  assert.deepEqual(forwarded.event.env, env)

}))

void test('Codex hook uses the ordinary CLI command and preserves independently chosen -p', () => scenario(async ({ fire, event }) => {
  if (process.platform === 'win32' || process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) return
  const ordinary = await fire({ agent: 'codex', command: 'codex' })
  assert.equal(ordinary.kind, 'continue')
  assert.match(ordinary.event.command, /'--env' 'review'.*'--' codex$/)
  assert.doesNotMatch(ordinary.event.command, /--native|--auth|--profile|NODE_OPTIONS|CODEX_HOME/)
  const named = await fire({ agent: 'codex', command: 'codex -p personal' })
  assert.equal(named.kind, 'continue')
  assert.equal(named.event.command, `${ordinary.event.command} -p personal`)
  const custom = { ...event, agent: 'codex', command: 'codex resume --last', env: { CODEX_HOME: 'external-transport' } }
  const forwarded = await fire(custom)
  assert.ok(forwarded.event.command.endsWith(custom.command))
  assert.deepEqual(forwarded.event.env, custom.env)
}))

void test('Orca-produced Codex argv and standalone CLI produce the same selection and cleanup', async () => {
  if (process.platform !== 'linux' || process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) return
  await scenario(async ({ fire, ambient, codex, policyPath, devicePath, work }) => {
    put(path.join(codex, 'independent.config.toml'), 'model_reasoning_effort="low"\n')
    const cli = fileURLToPath(new URL('../bin/acm.mjs', import.meta.url))
    const opts = { cwd: work, env: ambient('codex'), encoding: 'utf8' as const, timeout: 6000 }
    for (const profile of [undefined, 'independent']) {
      const result = await fire({ agent: 'codex', command: profile ? `codex -p ${profile}` : 'codex' })
      assert.equal(result.kind, 'continue')
      const integrated = spawnSync('/bin/sh', ['-c', result.event.command], opts)
      const direct = spawnSync(process.execPath, [cli, '--policy', policyPath, '--device', devicePath, '--env', 'review',
        '--workspace', work, '--', 'codex', ...(profile ? ['-p', profile] : [])], opts)
      assert.equal(integrated.status, 0, integrated.stderr)
      assert.equal(direct.status, 0, direct.stderr)
      assert.deepEqual(JSON.parse(integrated.stdout), JSON.parse(direct.stdout))
    }
    assert.ok(fs.readdirSync(ambient('codex').TMPDIR).filter((n: string) => n.startsWith('acm-sessions-'))
      .every((n: string) => fs.readdirSync(path.join(ambient('codex').TMPDIR, n)).length === 0))
  })
})

void test('Orca accepts workspace-independent v2 envs and keeps native -p separate', async () => {
  if (process.platform !== 'linux' || process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) return
  await scenario(async ({ child, row, fire, ambient, codex, policyPath, devicePath, config, work, other }) => {
    const folder = path.join(path.dirname(policyPath), 'profiles')
    fs.mkdirSync(folder, { mode: 0o700, recursive: true })
    fs.unlinkSync(path.join(folder, 'review.toml'))
    fs.writeFileSync(policyPath, 'version=2\n', { mode: 0o600 })
    fs.writeFileSync(path.join(folder, 'writing.toml'), '', { mode: 0o600 })
    fs.copyFileSync(path.join(folder, 'writing.toml'), path.join(folder, 'secondary.toml'))
    fs.writeFileSync(path.join(folder, 'broken.toml'), '[sets]\nbad=true\n')
    const plain = { version: 1, platform: 'linux', allowedWorkspaces: [work], acmProfiles: { writing: [work], secondary: [other] }, engines: config.engines,
      orca: { [row.id]: { workspace: work, acmProfile: 'writing', engines: ['codex'] } } }
    fs.writeFileSync(devicePath, encodeToml(plain))
    const mapped = await fire({ agent: 'codex', command: 'codex' })
    assert.match(mapped.event.command, /'--env' 'writing'.*'--' codex$/)
    assert.doesNotMatch(mapped.event.command, /--bot|--project/)
    fs.writeFileSync(devicePath, encodeToml({ ...plain, orca: { [row.id]: { workspace: work, acmProfile: 'secondary', engines: ['codex'] } } }))
    assert.match((await fire({ agent: 'codex', command: 'codex' })).event.command, /'--env' 'secondary'/)
    fs.writeFileSync(devicePath, encodeToml({ ...plain, orca: { [row.id]: { workspace: work, acmProfile: 'missing', engines: ['codex'] } } }))
    assert.equal((await fire({ agent: 'codex', command: 'codex' })).event.command, 'codex')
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
    assert.match(panel.localCommand, /'--env' 'writing'.*'--' codex -p 'independent'/)
    assert.doesNotMatch(panel.localCommand, /'--project'/)
    assert.ok(shared.localCommand, JSON.stringify(shared.error || shared.view?.issues))
    assert.doesNotMatch(shared.localCommand, /'--env'/)
    assert.equal(shared.view.context.acmProfile, undefined)
    assert.notEqual(shared.view.digest, panel.view.digest)
    assert.equal(mappedPanel.view.digest, panel.view.digest)
    const cli = fileURLToPath(new URL('../bin/acm.mjs', import.meta.url))
    const direct = spawnSync(process.execPath, [cli, 'preview', '--json', '--policy', tempSpec[0], '--device', tempSpec[1],
      '--env', 'writing', '--engine', 'codex', '--workspace', work, '--', '-p', 'independent'],
    { env, encoding: 'utf8', timeout: 6000 })
    assert.equal(direct.status, 0, direct.stderr || direct.stdout)
    assert.equal(panel.view.digest, JSON.parse(direct.stdout).digest)
  })
})

void test('Codex when disabled never rewrites a user-selected profile', () => scenario(async ({ fire, event }) => {
  const optional = { ...event, agent: 'codex', command: 'codex --profile=personal' }
  assert.deepEqual(await fire(optional), { kind: 'continue', event: optional })
}, { enabled: false }))

void test('workspaces need no registered path match and remote paths stay untouched', () => scenario(async ({ host, row, other, event, fire }) => {
  if (process.platform === 'win32' || process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) return
  host.respond('workspace.list', { workspaces: [{ ...row, path: other }], truncated: false })
  assert.match((await fire()).event.command, /'--env' 'review'.*'--' pi$/)
  host.respond('workspace.list', { workspaces: [{ ...row, path: '//wsl.localhost/Ubuntu/work' }], truncated: false })
  assert.deepEqual(await fire(), { kind: 'continue', event })
}))
