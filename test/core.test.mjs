import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { encodeToml, isLocalPath, readConfig, readUserConfig, resolveSelection, validateDevice, validatePolicy } from '../core/config.mjs';
import { adapterInfo, engineArgs, engineEnvironment, probeVersion } from '../core/adapters.mjs';
import { bindWorkspace, compare, doctor, prepare } from '../core/plan.mjs';
import { SessionStore } from '../core/store.mjs';
import { windowsDailyPlan } from '../core/win32-daily.mjs';
import { demo } from '../scripts/demo.mjs';
import './fixtures/isolated-discovery.mjs';

const rootDir = fileURLToPath(new URL('../', import.meta.url));
const cli = path.join(rootDir, 'bin/acm.mjs');
const fixtureDiscovery = new URL('./fixtures/isolated-discovery.mjs', import.meta.url).href;
const shared = () => readUserConfig(path.join(rootDir, 'examples/config.toml'), 'policy');
const modes = (result) => Object.fromEntries(result.items.map((x) => [x.id, x.mode]));

test('Windows native append uses the selected env independently of the old device field', () => {
  const device = { version: 1, platform: 'win32', win32DailyEnv: 'retired-env' };
  const policy = { version: 2, acmProfiles: { studio: { hooks: { require_native: true } } } };
  assert.equal(validateDevice(device, policy), device);
  const context = { engine: 'claude', acmProfile: 'studio' };
  const { view, instruction } = windowsDailyPlan(policy, device, context);
  assert.equal(view.env, 'studio');
  assert.equal(view.nativeHookDiscovery, 'preserved');
  assert.equal(instruction, undefined);
  assert.deepEqual(view.issues, []);
  assert.deepEqual(windowsDailyPlan(policy, undefined, context).view, view);
});

function fixture(t, engine = 'pi', project = 'demogame') {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-tests-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const example = demo(temp);
  const home = fs.mkdtempSync(path.join(temp, 'home-'));
  const ambient = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: temp, TMP: temp, TEMP: temp,
    ...(process.platform === 'win32' ? { SYSTEMROOT: process.env.SYSTEMROOT, WINDIR: process.env.WINDIR } : {}) };
  const policy = readUserConfig(example.policyPath, 'policy');
  const device = example.config;
  const context = { engine, project, workspace: example.workspaces[project][0] };
  const plan = (other = context) => prepare(policy, device, other, { ambient, home });
  return { ...example, temp, home, ambient, policy, device, context, plan, store: new SessionStore(temp) };
}

for (const platform of ['linux', 'darwin', 'win32']) test(`${platform}: 模拟平台作用域、独立来源和 demogame 专属技能`, () => {
  const policy = shared();
  const device = readUserConfig(path.join(rootDir, `examples/devices/${platform}.toml`), 'device');
  const selection = (project) => resolveSelection(policy, device, { project, engine: 'codex' });
  assert.equal(modes(selection('demogame'))['fixture-game-check'], 'explicit');
  assert.equal(modes(selection('demonotes'))['fixture-game-check'], 'disabled');
  assert.equal(modes(selection('film'))['fixture-game-check'], 'disabled');
  assert.equal(modes(selection('film'))['fixture-media-index'], platform === 'win32' ? 'disabled' : 'explicit');
  assert.equal(selection('demonotes').hooks[0].status, 'declared-not-executed');
});

test('优先级和硬约束：设备 > 项目 > 平台 > 默认，硬限制不可覆盖', (t) => {
  const { policy, device, context } = fixture(t);
  policy.platforms[device.platform] = { 'fixture-repo-review': 'explicit' };
  policy.projects.demogame['fixture-repo-review'] = 'universal';
  assert.equal(resolveSelection(policy, device, context).items.find((s) => s.id === 'fixture-repo-review').origin, 'project');
  device.overrides = { demogame: { 'fixture-repo-review': 'explicit' }, demonotes: { 'fixture-game-check': 'universal' } };
  assert.equal(modes(resolveSelection(policy, device, context))['fixture-repo-review'], 'explicit');
  assert.equal(modes(resolveSelection(policy, device, { ...context, project: 'demonotes' }))['fixture-game-check'], 'disabled');
  assert.equal(device.overrides.demonotes['fixture-game-check'], 'universal');
});

test('依赖缺失/模式不匹配、冲突和循环均显式阻止', (t) => {
  const { policy, device, context } = fixture(t);
  const resolve = () => resolveSelection(policy, device, context).issues;
  policy.projects.demogame['fixture-repo-review'] = 'disabled';
  assert.match(resolve().join(), /缺少已启用的依赖/);
  policy.projects.demogame['fixture-repo-review'] = 'explicit';
  policy.projects.demogame['fixture-game-check'] = 'universal';
  assert.match(resolve().join(), /不是自动可用/);
  policy.registry['fixture-repo-review'].requires = ['fixture-game-check'];
  policy.registry['fixture-repo-review'].conflicts = ['fixture-game-check'];
  assert.match(resolve().join(), /依赖环/);
  assert.match(resolve().join(), /能力冲突/);
});

test('拒绝重复 JSON 键、目录穿越、同一稳定来源多 ID 和设备错配', (t) => {
  const { policy, device, context, root } = fixture(t);
  const duplicate = path.join(root, 'dupe.json');
  fs.writeFileSync(duplicate, '{"registry":{"abc":{},"a\\u0062c":{}}}');
  assert.throws(() => readConfig(duplicate, 'policy'), { code: 'CONFIG_DUPLICATE' });
  policy.registry.copy = { ...policy.registry['fixture-repo-review'] };
  assert.throws(() => validatePolicy(policy), { code: 'SOURCE_CONFLICT' });
  policy.registry.copy.source = { root: 'assets', path: '../escape' };
  assert.throws(() => validatePolicy(policy), { code: 'INVALID' });
  delete policy.registry.copy;
  const other = device.platform === 'darwin' ? 'linux' : 'darwin';
  assert.throws(() => resolveSelection(policy, { ...device, platform: other }, { ...context, platform: device.platform }), { code: 'INVALID' });
});

test('Windows 不是 UNC / WSL / 相对盘符 / 重解析语法的本地路径', () => {
  assert.equal(isLocalPath('C:\\desk\\repo', 'win32'), true);
  for (const p of ['C:desk', '\\\\wsl.localhost\\Ubuntu\\repo', '\\\\wsl$\\Ubuntu\\x', 'C:\\x:stream', '\\\\?\\C:\\foo', 'C:\\CON\\foo', 'C:\\..\\foo']) assert.equal(isLocalPath(p, 'win32'), false);
  assert.equal(isLocalPath('/not-a-windows-path', 'win32'), false);
});

test('工作区错配、同一目录多个项目以及只登记父目录均拒绝', (t) => {
  const { device, root, context } = fixture(t);
  assert.throws(() => bindWorkspace(device, 'demogame', root), { code: 'WORKSPACE_MISMATCH' });
  const nested = fs.mkdtempSync(path.join(context.workspace, 'nested-'));
  assert.throws(() => bindWorkspace(device, 'demogame', nested), { code: 'WORKSPACE_MISMATCH' });
  device.workspaces.film.push(context.workspace);
  assert.throws(() => bindWorkspace(device, 'demogame', context.workspace), { code: 'WORKSPACE_AMBIGUOUS' });
});

for (const engine of ['pi', 'claude', 'dsh']) test(`${engine}: 原生显式字段、禁用不装配和回滚`, (t) => {
  const { plan, store, root } = fixture(t, engine);
  const prepared = plan();
  assert.deepEqual(prepared.view.issues, []);
  assert.equal(prepared.view.explicit, adapterInfo(engine).explicit);
  const { id, directory } = store.apply(prepared, { expect: prepared.view.digest });
  const manual = prepared.view.files.find((f) => f.name.endsWith('fixture-game-check/SKILL.md'));
  const content = fs.readFileSync(path.join(directory, manual.name), 'utf8');
  assert.ok(content.includes('disable-model-invocation: true'));
  assert.ok(prepared.view.files.some((f) => f.name.endsWith('references/checklist.md')));
  assert.ok(!prepared.view.files.some((f) => f.name.includes('fixture-notes-review') || f.name.includes('fixture-media-index')));
  assert.deepEqual(store.rollback(id), { id, removed: true });
  assert.equal(fs.existsSync(directory), false);
  assert.equal(fs.existsSync(path.join(root, 'assets/Skills/personal/fixture-game-check/SKILL.md')), true);
});

test('第三方、旧 active 和外部路径只作为只读输入；不扫描附近其它技能', (t) => {
  const { device, policy, plan, context, root } = fixture(t);
  const foreign = path.join(root, 'foreign');
  fs.cpSync(path.join(device.roots.assets, 'Skills/third-party/fixture-media-index'), path.join(foreign, 'package'), { recursive: true });
  device.roots.foreign = foreign;
  const film = { ...context, project: 'film', workspace: device.workspaces.film[0] };
  const demonotes = { ...context, project: 'demonotes', workspace: device.workspaces.demonotes[0] };
  if (device.platform !== 'win32') assert.ok(plan(film).view.files.some((f) => f.name.endsWith('fixture-media-index/SKILL.md')));
  assert.ok(plan(demonotes).view.files.some((f) => f.name.endsWith('fixture-notes-review/SKILL.md')));
  policy.registry['fixture-repo-review'].source = { root: 'foreign', path: 'package', kind: 'external' };
  assert.deepEqual(plan().view.issues, []);
  assert.match(fs.readFileSync(path.join(foreign, 'package/SKILL.md'), 'utf8'), /name: fixture-media-index/);
});

test('来源别名冲突；禁止符号链接、密钥路径及不完整资产', (t) => {
  const { policy, device, plan, root } = fixture(t);
  device.roots.alias = device.roots.assets;
  policy.registry['fixture-game-check'].source = { ...policy.registry['fixture-repo-review'].source, root: 'alias' };
  assert.match(plan().view.issues.join(), /来源冲突/);
  policy.registry['fixture-game-check'].source = shared().registry['fixture-game-check'].source;
  const assetDir = path.join(device.roots.assets, 'Skills/personal/fixture-game-check');
  policy.registry['fixture-game-check'].files = ['.env'];
  fs.writeFileSync(path.join(assetDir, '.env'), 'test fixture only');
  assert.match(plan().view.issues.join(), /私密/);
  policy.registry['fixture-game-check'].files = ['missing.txt'];
  assert.match(plan().view.issues.join(), /缺失/);
  if (process.platform !== 'win32') {
    fs.writeFileSync(path.join(root, 'outside.txt'), 'external fixture');
    fs.symlinkSync(path.join(root, 'outside.txt'), path.join(assetDir, 'linked.txt'));
    policy.registry['fixture-game-check'].files = ['linked.txt'];
    assert.match(plan().view.issues.join(), /符号链接/);
  }
});

test('发现既有全局或项目技能均拒绝切换，保留原先官方/用户调用策略', (t) => {
  for (const engine of ['pi', 'claude', 'dsh']) {
    const { plan, context, home } = fixture(t, engine);
    for (const dir of [context.workspace, path.dirname(context.workspace)]) {
      const skills = path.join(dir, '.agents/skills');
      fs.mkdirSync(path.join(skills, 'unmanaged'), { recursive: true });
      assert.ok(plan().view.pollution.some((p) => p.kind === 'project' && p.blocked && p.path === skills));
    }
    fs.mkdirSync(path.join(home, engine === 'claude' ? '.claude/skills/unmanaged' : '.agents/skills/unmanaged'), { recursive: true });
    assert.ok(plan().view.pollution.some((p) => p.kind === 'global' && p.blocked && p.path.startsWith(home)));
    if (engine === 'pi') {
      fs.mkdirSync(path.join(context.workspace, '.pi'));
      fs.writeFileSync(path.join(context.workspace, '.pi/settings.json'), '{}');
      assert.ok(plan().view.pollution.some((p) => p.blocked));
    }
  }
});

test('Codex 已见到的官方技能不能被同名 ACM 技能遮蔽', (t) => {
  const f = fixture(t, 'codex');
  f.policy.registry.imagegen = { description: 'Fixture should not replace official imagegen.', source: { root: 'assets', path: 'Skills/personal/local-imagegen' } };
  f.policy.defaults.imagegen = 'explicit';
  assert.match(f.plan().view.issues.join(), /官方技能同名/);
  assert.equal(f.plan().view.files.some((file) => file.name.includes('/imagegen/')), false);
  assert.ok(f.plan().view.official.names.includes('imagegen'));
});

test('发现缺失引擎且不启动模型，拒绝错误版本/逃逸参数；环境白名单不持久化密钥', (t) => {
  const { device, ambient, policy, context } = fixture(t);
  device.engines.pi = { executable: path.join(context.workspace, 'missing') };
  const info = doctor(policy, device, context, { ambient });
  assert.deepEqual(info.engine, { code: 'ENGINE_MISSING', compatible: false });
  assert.throws(() => probeVersion(device, 'pi', { ambient }), { code: 'ENGINE_MISSING' });
  for (const p of ['--no-skills', '@some-file', 'hello\nworld']) assert.throws(() => engineArgs('/tmp/private', 'pi', [], p));
  const src = { PATH: process.env.PATH, OPENAI_API_KEY: 'example-not-a-real-key', NODE_OPTIONS: '--require /other', CODEX_HOME: '/other' };
  const first = engineEnvironment('/tmp/private', 'codex', { ambient: src });
  assert.equal(first.OPENAI_API_KEY, undefined);
  assert.equal(first.NODE_OPTIONS, undefined);
  assert.notEqual(first.CODEX_HOME, src.CODEX_HOME);
  assert.equal(engineEnvironment('/tmp/private', 'codex', { ambient: src, auth: true }).OPENAI_API_KEY, src.OPENAI_API_KEY);
});

test('声明 Hook 只读可见；缺依赖可诊断；必需 Hook 和事件顺序冲突阻断', (t) => {
  const { policy, store, plan, context, workspaces } = fixture(t);
  const note = { ...context, project: 'demonotes', workspace: workspaces.demonotes[0] };
  const original = plan(note);
  assert.equal(original.view.hooks[0].sourceStatus, 'present-unreviewed');
  assert.deepEqual(original.view.hooks[0].missingDependencies, ['external-linter']);
  assert.ok(original.view.files.every((f) => !f.name.toLowerCase().includes('hook')));
  const hook = policy.hooks['commit-reminder'];
  hook.required = true;
  assert.throws(() => plan(note), /审批\/必需/);
  hook.onFailure = 'deny';
  policy.hooks.copy = { ...hook, source: { ...hook.source, path: 'Hooks/third-party/different' } };
  const result = plan(note);
  assert.match(result.view.issues.join(), /必需 Hook/);
  assert.match(result.view.issues.join(), /顺序冲突/);
  assert.throws(() => store.apply(result), { code: 'PLAN_BLOCKED' });
});

test('预览漂移、diff、失败原子清理、锁与生成物漂移保留现场', (t) => {
  const { plan, store, device } = fixture(t);
  const before = plan();
  fs.appendFileSync(path.join(device.roots.assets, 'Skills/personal/fixture-repo-review/SKILL.md'), '\nAdded evidence.\n');
  const after = plan();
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
  return ['--import', fixtureDiscovery, cli, action, '--policy', f.policyPath, '--device', f.devicePath, '--project', ctx.project,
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
  const results = await Promise.all(Array.from({ length: 6 }, () => spawnResult(f, command(f, 'apply'))));
  assert.ok(results.every((r) => r.status === 0), JSON.stringify(results));
  const sessions = results.map((r) => JSON.parse(r.out));
  assert.equal(new Set(sessions.map((s) => s.id)).size, 6);
  const rollbacks = await Promise.all(sessions.map((s) => spawnResult(f, [cli, 'rollback', '--session', s.id])));
  assert.ok(rollbacks.every((r) => r.status === 0), JSON.stringify(rollbacks));
  assert.deepEqual(fs.readdirSync(f.store.root), []);
});

test('同一项目不同角色并发：独立 AGENTS.md、层次稳定、仓库原生文件不变', async (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.context.workspace, 'AGENTS.md'), 'NATIVE-REPO-FIXTURE\n');
  const roles = ['reviewer', 'developer'];
  const results = await Promise.all(roles.map((role) => spawnResult(f, command(f, 'apply', '--role', role))));
  assert.ok(results.every((r) => r.status === 0), JSON.stringify(results));
  const sessions = results.map((r) => JSON.parse(r.out));
  assert.notEqual(sessions[0].digest, sessions[1].digest);
  const files = sessions.map((s) => fs.readFileSync(path.join(s.directory, 'runtime/pi/AGENTS.md'), 'utf8'));
  assert.match(files[0], /Review role/);
  assert.doesNotMatch(files[0], /Development role|NATIVE-REPO-FIXTURE/);
  assert.match(files[1], /Development role/);
  assert.doesNotMatch(files[1], /Review role|NATIVE-REPO-FIXTURE/);
  const fragments = f.plan({ ...f.context, role: 'reviewer' }).view.instructions.fragments;
  const expected = ['baseline', ...(process.platform === 'linux' ? ['platform'] : []), 'project', 'workspace', 'reviewer', 'engine', 'device'];
  assert.deepEqual(fragments.map((item) => item.id), expected);
  for (const { id } of sessions) f.store.rollback(id);
  assert.equal(fs.readFileSync(path.join(f.context.workspace, 'AGENTS.md'), 'utf8'), 'NATIVE-REPO-FIXTURE\n');
});

test('指令：未批准或内容变化只预览；必需、重复内容、冲突、业务工作区来源都拒绝', (t) => {
  const f = fixture(t);
  const { context, policy, device, plan } = f;
  const baseline = policy.instructions.baseline;
  delete device.instructionApprovals.baseline;
  assert.equal(plan().view.instructions.activation, 'preview-only');
  baseline.requiresNative = true;
  assert.match(plan().view.issues.join(), /必需原生指令/);
  baseline.requiresNative = false;
  policy.instructions.baselineCopy = { ...baseline }; // invalid stable identifier
  assert.throws(() => plan(), { code: 'INVALID' });
  delete policy.instructions.baselineCopy;
  const copy = 'Instructions/personal/duplicate/AGENTS.md';
  fs.mkdirSync(path.join(device.roots.assets, path.dirname(copy)), { recursive: true });
  fs.copyFileSync(path.join(device.roots.assets, baseline.source.path), path.join(device.roots.assets, copy));
  policy.instructions.duplicate = { source: { ...baseline.source, path: copy }, conflicts: ['baseline'] };
  assert.match(plan().view.issues.join(), /内容重复/);
  assert.match(plan().view.issues.join(), /指令冲突/);
  delete policy.instructions.duplicate;
  device.roots.project = context.workspace;
  fs.writeFileSync(path.join(context.workspace, 'AGENTS.md'), 'untrusted native text');
  baseline.source = { root: 'project', path: 'AGENTS.md', kind: 'external' };
  assert.match(plan().view.issues.join(), /不能来自已登记/);
});

test('Claude bare 不接管带子目录原生指令的项目；Codex 拒绝必需片段耗尽原生预算', (t) => {
  const f = fixture(t, 'claude');
  const child = fs.mkdtempSync(path.join(f.context.workspace, 'component-'));
  fs.writeFileSync(path.join(child, 'CLAUDE.md'), 'Fixture native requirements.\n');
  assert.ok(f.plan().view.pollution.some((x) => x.blocked && x.path.endsWith('CLAUDE.md')));
  fs.writeFileSync(path.join(f.context.workspace, 'AGENTS.md'), 'x'.repeat(32 * 1024));
  f.policy.instructions.baseline.requiresNative = true;
  const codex = f.plan({ ...f.context, engine: 'codex' });
  assert.match(codex.view.issues.join(), /原生指令预算/);
});

test('检测已有个人设置和安全门禁，不读取、迁移或抑制它们', (t) => {
  const f = fixture(t);
  const settings = path.join(f.home, '.pi/agent/settings.json');
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.writeFileSync(settings, '{"unknownSafetyPolicy":"fixture"}');
  const plan = f.plan();
  assert.ok(plan.view.pollution.some((x) => x.kind === 'safety' && x.blocked));
  assert.throws(() => f.store.apply(plan), { code: 'PLAN_BLOCKED' });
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
  assert.equal(JSON.parse(changed.stderr).error.code, 'ENGINE_VERSION');
});
