import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { encodeToml, isLocalPath, readConfig, resolveSelection, validateDevice, validatePolicy } from '../core/config.mjs';
import { adapterInfo, engineEnvironment, probeVersion } from '../core/adapters.mjs';
import { compare, doctor, hash, prepare } from '../core/plan.mjs';
import { SessionStore } from '../core/store.mjs';
import './fixtures/isolated-discovery.mjs';

const rootDir = fileURLToPath(new URL('../', import.meta.url));
const cli = path.join(rootDir, 'bin/acm.mjs');
const fixtureDiscovery = new URL('./fixtures/isolated-discovery.mjs', import.meta.url).href;

function fixture(t, engine = 'pi') {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'acm-tests-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home'), workspace = path.join(root, 'work/project');
  fs.mkdirSync(home);
  fs.mkdirSync(workspace, { recursive: true });
  const ambient = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: root, TMP: root, TEMP: root,
    ...(process.platform === 'win32' ? { SYSTEMROOT: process.env.SYSTEMROOT, WINDIR: process.env.WINDIR } : {}) };
  const policy = { version: 2 };
  const device = { version: 1, platform: process.platform, engines: {} };
  const policyPath = path.join(root, 'config.toml'), devicePath = path.join(root, 'device.toml');
  fs.writeFileSync(policyPath, encodeToml(policy), { mode: 0o600 });
  fs.writeFileSync(devicePath, encodeToml(device), { mode: 0o600 });
  const context = { engine, workspace };
  const plan = () => prepare(policy, device, context, { ambient, home });
  return { root, home, policyPath, devicePath, ambient, policy, device, context, plan, store: new SessionStore(root) };
}

test('duplicate JSON keys and malformed configuration references are reported', t => {
  const { root, device, policy, context } = fixture(t);
  const duplicate = path.join(root, 'dupe.json');
  fs.writeFileSync(duplicate, '{"object":{"abc":{},"a\\u0062c":{}}}');
  assert.throws(() => readConfig(duplicate, 'fixture'), { code: 'CONFIG_DUPLICATE' });
  assert.throws(() => validatePolicy({ ...policy, instructions: { file: '../escape.md' } }), { code: 'ASSEMBLY_CONFIG' });
  assert.throws(() => resolveSelection(policy, { ...device, platform: true }, context), { code: 'INVALID' });
});

test('env selection is independent of the old Windows device field', () => {
  const device = { version: 1, platform: 'win32', win32DailyEnv: 'retired-env' };
  const policy = { version: 2, acmProfiles: { studio: { hooks: { require_native: true } } } };
  assert.equal(validateDevice(device, policy), device);
  const context = { engine: 'claude', acmProfile: 'studio' };
  const { assembly } = resolveSelection(policy, device, context);
  assert.equal(assembly.hooks.require_native, true);
  assert.deepEqual(resolveSelection(policy, undefined, context).assembly, assembly);
});

test('Windows 不是 UNC / WSL / 相对盘符 / 重解析语法的本地路径', () => {
  assert.equal(isLocalPath('C:\\desk\\repo', 'win32'), true);
  for (const p of ['C:desk', '\\\\wsl.localhost\\Ubuntu\\repo', '\\\\wsl$\\Ubuntu\\x', 'C:\\x:stream', '\\\\?\\C:\\foo', 'C:\\CON\\foo', 'C:\\..\\foo']) assert.equal(isLocalPath(p, 'win32'), false);
  assert.equal(isLocalPath('/not-a-windows-path', 'win32'), false);
});


test('preview reports native global and project sources without blocking', (t) => {
  for (const engine of ['codex', 'pi', 'claude']) {
    const { plan, context, home } = fixture(t, engine);
    for (const dir of [context.workspace, path.dirname(context.workspace)]) {
      const skills = path.join(dir, '.agents/skills');
      fs.mkdirSync(path.join(skills, 'unmanaged'), { recursive: true });
      assert.ok(plan().view.pollution.some((p) => p.kind === 'project' && !p.blocked && p.path === skills));
    }
    fs.mkdirSync(path.join(home, engine === 'claude' ? '.claude/skills/unmanaged' : '.agents/skills/unmanaged'), { recursive: true });
    assert.ok(plan().view.pollution.some((p) => p.kind === 'global' && !p.blocked && p.path.startsWith(home)));
    if (engine === 'pi') {
      fs.mkdirSync(path.join(context.workspace, '.pi'));
      fs.writeFileSync(path.join(context.workspace, '.pi/settings.json'), '{}');
      assert.ok(plan().view.pollution.some((p) => p.path.endsWith('settings.json') && !p.blocked));
    }
  }
});

test('device executable bindings accept only the three managed engines', t => {
  const { device, policy } = fixture(t);
  device.engines = { codex: {}, pi: {}, claude: {} };
  assert.equal(validateDevice(device, policy), device);
  for (const engine of ['dsh', 'opencode', 'hermes', 'external-fixture']) {
    assert.throws(() => validateDevice({ ...device, engines: { ...device.engines, [engine]: {} } }, policy),
      /engines 标识符/);
  }
});


test('发现缺失引擎，版本探针环境隔离密钥', (t) => {
  const { device, ambient, policy, context } = fixture(t);
  device.engines.pi = { executable: path.join(context.workspace, 'missing') };
  const info = doctor(policy, device, context, { ambient });
  assert.deepEqual(info.engine, { code: 'ENGINE_MISSING', compatible: false });
  assert.throws(() => probeVersion(device, 'pi', { ambient }), { code: 'ENGINE_MISSING' });
  const src = { PATH: process.env.PATH, OPENAI_API_KEY: 'example-not-a-real-key', NODE_OPTIONS: '--require /other', CODEX_HOME: '/other' };
  const first = engineEnvironment('/tmp/private', 'codex', { ambient: src });
  assert.equal(first.OPENAI_API_KEY, undefined);
  assert.equal(first.NODE_OPTIONS, undefined);
  assert.notEqual(first.CODEX_HOME, src.CODEX_HOME);
  assert.equal(engineEnvironment('/tmp/private', 'codex', { ambient: src, auth: true }).OPENAI_API_KEY, src.OPENAI_API_KEY);
});


test('预览漂移、diff、失败原子清理、锁与生成物漂移保留现场', (t) => {
  const { plan, store } = fixture(t);
  const draft = content => {
    const base = plan();
    const data = Buffer.from(content);
    const name = 'bundle/skills/fixture/SKILL.md';
    base.contents.set(name, data);
    base.view.files.push({ name, sha256: hash(data), bytes: data.length });
    base.view.digest = hash(data);
    return base;
  };
  const before = draft('Original.');
  const after = draft('Added evidence.');
  assert.notEqual(before.view.digest, after.view.digest);
  assert.ok(compare(before.view, after.view).files.some((f) => f.change === 'modify'));
  assert.throws(() => store.apply(after, { expect: before.view.digest }), { code: 'PREVIEW_DRIFT' });
  assert.throws(() => store.apply(after, { failPoint: () => { throw new Error('before publication'); } }), /before publication/);
  assert.deepEqual(fs.readdirSync(store.root), []);
  const a = store.apply(after);
  const b = store.apply(after);
  assert.notEqual(a.directory, b.directory);
  assert.deepEqual(compare(store.verify(a.id), after.view).files, []);
  const unlock = store.lock(a.id);
  assert.throws(() => store.rollback(a.id), { code: 'SESSION_BUSY' });
  unlock();
  fs.writeFileSync(path.join(a.directory, after.view.files[0].name), 'manually modified');
  assert.throws(() => store.rollback(a.id), { code: 'SESSION_DRIFT' });
  assert.equal(fs.existsSync(a.directory), true);
  assert.ok(store.rollback(b.id).removed);
});

function command(f, action, ...rest) {
  const ctx = f.context;
  return ['--import', fixtureDiscovery, cli, action, '--policy', f.policyPath, '--device', f.devicePath,
    '--engine', ctx.engine, '--workspace', ctx.workspace, ...rest];
}
function spawnResult(f, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: f.context.workspace, env: f.ambient, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', (data) => { out += data; });
    child.stderr.on('data', (data) => { err += data; });
    child.once('error', reject);
    child.once('close', (status) => resolve({ status, out, err }));
  });
}

test('并发独立 CLI 装配/回滚，每份清单只持有各自会话', async (t) => {
  const f = fixture(t);
  const results = await Promise.all(Array.from({ length: 6 }, () => spawnResult(f, command(f, 'apply', '--json'))));
  assert.ok(results.every((r) => r.status === 0), JSON.stringify(results));
  const sessions = results.map((r) => JSON.parse(r.out));
  assert.equal(new Set(sessions.map((s) => s.id)).size, 6);
  const rollbacks = await Promise.all(sessions.map((s) => spawnResult(f, [cli, 'rollback', '--session', s.id])));
  assert.ok(rollbacks.every((r) => r.status === 0), JSON.stringify(rollbacks));
  assert.deepEqual(fs.readdirSync(f.store.root), []);
});


test('检测已有个人设置和安全门禁，不读取、迁移或抑制它们', (t) => {
  const f = fixture(t);
  const settings = path.join(f.home, '.pi/agent/settings.json');
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.writeFileSync(settings, '{"unknownSafetyPolicy":"fixture"}');
  const plan = f.plan();
  assert.ok(plan.view.pollution.some((x) => x.kind === 'safety' && !x.blocked));
  const session = f.store.apply(plan);
  f.store.rollback(session.id);
  assert.equal(fs.readFileSync(settings, 'utf8'), '{"unknownSafetyPolicy":"fixture"}');
});

test('Pi shell 包装器可能修改全局设置，即使仅 --version，也不执行', (t) => {
  if (process.platform === 'win32') return;
  const f = fixture(t);
  const wrapper = path.join(f.root, 'pi-wrapper');
  const sentinel = path.join(f.root, 'must-not-write');
  fs.writeFileSync(wrapper, `#!/bin/sh\nprintf unsafe > '${sentinel}'\n`, { mode: 0o700 });
  f.device.engines.pi = { executable: wrapper };
  assert.throws(() => probeVersion(f.device, 'pi', { ambient: f.ambient }), { code: 'ENGINE_WRAPPER' });
  assert.equal(fs.existsSync(sentinel), false);
});

test('独立 run 使用真实 argv/cwd/env 边界；引擎退出后清理（假引擎，不联网）', (t) => {
  const f = fixture(t);
  const stub = path.join(f.root, 'fake-pi.mjs');
  fs.writeFileSync(stub, `if(process.argv[2]==='--version') console.log('1.10.0'); else console.log(JSON.stringify({ args:process.argv.slice(2), cwd:process.cwd(), home:process.env.HOME, inherited:!!process.env.OPENAI_API_KEY, ambient:!!process.env.CLAUDE_CONFIG_DIR }));`);
  f.device.engines.pi = { executable: process.execPath, nodeEntry: stub };
  fs.writeFileSync(f.devicePath, encodeToml(f.device));
  f.ambient.OPENAI_API_KEY = 'test-value-not-a-secret';
  f.ambient.CLAUDE_CONFIG_DIR = '/must-not-inherit';
  const result = spawnSync(process.execPath, command(f, 'run', '--', 'literal $(not a shell)'), { env: f.ambient, encoding: 'utf8', timeout: 5000 });
  assert.equal(result.status, 0, result.stderr);
  const recorded = JSON.parse(result.stdout);
  assert.equal(recorded.args.at(-1), 'literal $(not a shell)');
  assert.ok(recorded.args.includes('--no-skills'));
  assert.equal(recorded.inherited, false);
  assert.equal(recorded.ambient, false);
  assert.equal(recorded.cwd, f.context.workspace);
  assert.ok(!fs.existsSync(recorded.home));
  assert.deepEqual(fs.readdirSync(f.store.root), []);
  fs.writeFileSync(stub, `console.log('2.0.0')`);
  const changed = spawnSync(process.execPath, command(f, 'run'), { env: f.ambient, encoding: 'utf8', timeout: 5000 });
  assert.equal(changed.status, 0, changed.stderr);
  assert.equal(changed.stdout.trim(), '2.0.0');
});
