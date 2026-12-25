import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { encodeToml } from '../core/config.mjs';
import { verifiedVersions } from '../core/adapters.mjs';
import { nativeLaunchArgs } from '../core/native.mjs';
import { prepare } from '../core/plan.mjs';
import { SessionStore } from '../core/store.mjs';
import { nativeFixture, put } from '../scripts/native-fixture.mjs';

const cli = fileURLToPath(new URL('../bin/acm.mjs', import.meta.url));
const linux = { skip: process.platform !== 'linux' };
test('Codex compatibility stays platform-specific and exact across Windows upgrades and rollback', () => {
  assert.deepEqual(verifiedVersions('codex', 'win32'), ['0.180.0', '0.179.0', '0.177.4']);
  assert.deepEqual(verifiedVersions('codex', 'linux'), ['0.178.0', '0.179.0', '0.180.0']);
  assert.ok(!verifiedVersions('codex', 'linux').includes('0.179.1'));
  assert.ok(!verifiedVersions('codex', 'win32').includes('0.179.1'));
});
function fixture(t) {
  const f = nativeFixture(fs.mkdtempSync(path.join(os.tmpdir(), 'acm-native-test-')));
  t.after(() => fs.rmSync(f.temp, { recursive: true, force: true }));
  const prepareFor = (engine, role, project) => prepare(f.policy, f.device, f.context(engine, role, project), { ambient: f.ambient(engine) });
  return { ...f, plan: prepareFor, store: new SessionStore(f.temp) };
}

test('Codex 无命名文件：共用原生根，只添加业务指令和个人禁用增量，可并发回滚', linux, (t) => {
  const f = fixture(t);
  const base = path.join(f.codex, 'config.toml');
  fs.appendFileSync(base, '\n[mcp_servers.never-copy]\ncommand = "/bin/true"\n[mcp_servers.never-copy.env]\nPASSWORD = "PASSWORD_MUST_NOT_LEAVE_NATIVE_CONFIG"\n');
  const original = fs.readFileSync(base, 'utf8');
  const plans = [f.plan('codex'), f.plan('codex', 'developer'), f.plan('codex', 'reviewer', 'demonotes')];
  assert.ok(plans.every((p) => p.view.native.root === f.codex && !Object.keys(p.native.envOverrides).length));
  assert.equal(fs.readdirSync(f.codex).some((n) => n.endsWith('.config.toml')), false);
  const sessions = plans.map((plan) => f.store.apply(plan, { expect: plan.view.digest }));
  assert.equal(new Set(sessions.map((s) => s.id)).size, 3);
  const args = sessions.map(({ directory }, i) => nativeLaunchArgs(directory, plans[i]));
  for (const argv of args) {
    assert.ok(argv.some((arg) => arg.startsWith('skills.config=') && !arg.includes('native-codex-disabled')));
    assert.ok(!argv.includes('--profile') && !argv.includes('-p'));
    assert.doesNotMatch(argv.join('\n'), /NEVER|PASSWORD|mcp_servers|sandbox_mode|approval_policy|hooks/);
  }
  assert.doesNotMatch(args[0].find((arg) => arg.startsWith('skills.config=')), /fixture-game-check/);
  assert.match(args[1].find((arg) => arg.startsWith('skills.config=')), /fixture-game-check/);
  assert.ok(plans.every((p) => p.view.files.every((x) => !x.name.endsWith('SKILL.md') && !x.name.endsWith('config.toml'))));
  for (const { id } of sessions) assert.equal(f.store.rollback(id).removed, true);
  assert.equal(fs.readFileSync(base, 'utf8'), original);
});

test('Codex HOME 下认得同一默认层；可选原生选项保持原指令，叠加冲突才拒绝', linux, (t) => {
  const f = fixture(t);
  const workspace = path.join(f.home, 'worktrees', 'demogame');
  fs.mkdirSync(workspace, { recursive: true });
  f.device.workspaces.demogame = [workspace];
  f.device.aliases['demogame-main'] = workspace;
  put(path.join(f.codex, 'alternate.config.toml'), 'developer_instructions="NATIVE_VALUE_MUST_NOT_BE_EXPORTED"\n');
  const ctx = { ...f.context('codex'), workspace, codexProfile: 'alternate' };
  f.policy.instructions.reviewer.requiresNative = true;
  assert.match(prepare(f.policy, f.device, ctx, { ambient: f.ambient('codex') }).view.issues.join(), /已有 developer_instructions/);
  const policy = { ...f.policy, instructions: {} };
  const device = { ...f.device, instructionApprovals: {} };
  const plan = prepare(policy, device, ctx, { ambient: f.ambient('codex') });
  assert.deepEqual(plan.view.issues, []);
  assert.equal(plan.view.native.developerInstructions, 'native-unchanged');
  assert.doesNotMatch(JSON.stringify(plan), /NATIVE_VALUE_MUST_NOT_BE_EXPORTED/);
  const applied = f.store.apply(plan);
  const argv = nativeLaunchArgs(applied.directory, plan);
  assert.deepEqual(argv.slice(0, 3), ['--no-daemon', '--profile', 'alternate']);
  assert.ok(!argv.some((arg) => arg.startsWith('developer_instructions=')));
  assert.equal(f.store.rollback(applied.id).removed, true);
  fs.mkdirSync(path.join(workspace, '.codex'));
  fs.symlinkSync(path.join(f.codex, 'config.toml'), path.join(workspace, '.codex/config.toml'));
  const annotated = prepare(policy, device, ctx, { ambient: f.ambient('codex') }).view;
  assert.deepEqual(annotated.issues, []);
  assert.ok(annotated.pollution.some(row => row.reason === '项目含原生 Codex 配置' && !row.blocked));
});

test('Codex 拒绝失效的显式选项、旧业务绑定、默认指令冲突、原生禁用和同名；不回落', linux, (t) => {
  const f = fixture(t);
  const args = { ambient: f.ambient('codex') };
  const ctx = f.context('codex');
  assert.match(prepare(f.policy, f.device, { ...ctx, codexProfile: 'missing' }, args).view.issues.join(), /不退回默认/);
  assert.throws(() => prepare(f.policy, { ...f.device, native: { demogame: { codex: { root: f.codex, profile: 'old' } } } }, ctx, args), { code: 'CODEX_MIGRATION' });
  const errors = () => f.plan('codex').view.issues.join('；');
  const base = path.join(f.codex, 'config.toml');
  const original = fs.readFileSync(base, 'utf8');
  put(base, 'profile = "old"\n' + original);
  assert.match(errors(), /旧 profile\/profiles/);
  put(base, 'developer_instructions = "NATIVE_PLATFORM_MARKER"\n' + original);
  assert.match(errors(), /已有 developer_instructions/);
  put(base, original);
  const nativePath = path.join(f.home, '.agents/skills/fixture-game-check/SKILL.md');
  fs.appendFileSync(base, `\n[[skills.config]]\npath=${JSON.stringify(nativePath)}\nenabled=false\n`);
  assert.match(errors(), /原生禁用/);
  fs.writeFileSync(base, original);
  put(path.join(f.work, '.agents/skills/other-id/SKILL.md'), '---\nname: fixture-game-check\ndescription: collision\n---\n');
  assert.match(errors(), /同名来源不明/);
  put(path.join(f.work, '.codex/config.toml'), 'approval_policy="never"');
  const blocked = f.plan('codex');
  assert.match(blocked.view.issues.join('；'), /同名来源不明/);
  assert.equal(blocked.view.native.status, 'blocked');
  assert.throws(() => f.store.apply(blocked), { code: 'PLAN_BLOCKED' });
});

test('Codex CLI 保持 HOME、认证环境及默认入口；可选 -p 和迁移冲突绝不静默', linux, (t) => {
  const f = fixture(t);
  const stub = put(path.join(f.temp, 'codex-capture.mjs'), `
    if (process.argv[2] === '--version') console.log('codex-cli 0.178.0');
    else console.log(JSON.stringify({ argv: process.argv.slice(2), root: process.env.CODEX_HOME || null, home: process.env.HOME, cwd: process.cwd(), inherited: process.env.ACM_TEST_ID }));`);
  f.device.engines.codex = { executable: process.execPath, nodeEntry: stub };
  fs.writeFileSync(f.devicePath, encodeToml(f.device));
  const invoke = (action, extra = [], policyPath = f.policyPath) => spawnSync(process.execPath, [cli, action, '--policy', policyPath, '--device', f.devicePath,
    '--project', 'demogame', '--engine', 'codex', '--role', 'reviewer', '--workspace', f.work, ...extra],
  { env: { ...f.ambient('codex'), ACM_TEST_ID: 'inherit-me' }, encoding: 'utf8', timeout: 4000 });
  const defaultRun = invoke('run', ['--expect', f.plan('codex').view.digest]);
  assert.equal(defaultRun.status, 0, defaultRun.stderr);
  const { argv, root, home, cwd, inherited } = JSON.parse(defaultRun.stdout);
  assert.deepEqual([root, home, cwd, inherited], [null, f.home, f.work, 'inherit-me']);
  assert.ok(!argv.includes('--profile') && !argv.includes('-p'));
  const passthrough = { version: 1, registry: {}, projects: { demogame: {}, demonotes: {}, film: {} }, roles: ['reviewer'] };
  const bare = prepare(passthrough, { ...f.device, instructionApprovals: {} }, f.context('codex'), { ambient: f.ambient('codex') });
  assert.deepEqual(bare.view.issues, []);
  assert.deepEqual(nativeLaunchArgs(f.temp, bare), []);
  assert.match(argv.find((a) => a.startsWith('developer_instructions=')), /Review role/);
  const named = put(path.join(f.codex, 'personal.config.toml'), 'model_reasoning_effort = "low"');
  const selected = JSON.parse(invoke('preview', ['--json', '-p', 'personal']).stdout);
  assert.equal(selected.native.engineOption.profile, 'personal');
  const signed = invoke('run', ['--profile=personal', '--expect', selected.digest]);
  assert.equal(signed.status, 0, signed.stderr);
  assert.deepEqual(JSON.parse(signed.stdout).argv.slice(0, 3), ['--no-daemon', '--profile', 'personal']);
  assert.equal(JSON.parse(invoke('run', ['--profile=absent']).stderr).error.code, 'PLAN_BLOCKED');
  put(named, 'developer_instructions = "NATIVE_OPTION_PREEXISTS"');
  assert.match(invoke('run', ['-p', 'personal']).stderr, /不能安全追加/);
  const projectPolicy = put(path.join(f.work, 'forged-policy.toml'), encodeToml(f.policy));
  assert.equal(JSON.parse(invoke('preview', ['--json'], projectPolicy).stderr).error.code, 'CONFIG_TRUST');
  assert.deepEqual(fs.readdirSync(f.store.root), []);
});

test('一次性平台指令迁移不暴露正文、不登记批准、不覆盖文件、不丢弃其他字段', linux, (t) => {
  const f = fixture(t);
  const script = fileURLToPath(new URL('../scripts/stage-platform-guidance.py', import.meta.url));
  const base = path.join(f.temp, 'staged.md');
  const old = put(path.join(f.temp, 'input.toml'), 'developer_instructions = "SYNTHETIC_PRIVATE_GUIDANCE"\n');
  const invoke = (source, target, ...options) => spawnSync('/usr/bin/python3', [script, source, target, ...options], { encoding: 'utf8', timeout: 3000 });
  const ok = invoke(old, base);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).approval, 'not-granted');
  assert.doesNotMatch(ok.stdout, /SYNTHETIC_PRIVATE_GUIDANCE/);
  assert.equal(fs.statSync(base).mode & 0o777, 0o600);
  assert.equal(invoke(old, base).status, 2);
  const withTool = put(path.join(f.temp, 'mcp.toml'), 'developer_instructions = "SYNTHETIC_PRIVATE_GUIDANCE"\n[mcp_servers.fixture]\ncommand = "example"\n');
  const blocked = invoke(withTool, path.join(f.temp, 'not-written.md'));
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /non-instruction fields/);
  assert.ok(!fs.existsSync(path.join(f.temp, 'not-written.md')));
  const reviewedSplit = invoke(withTool, path.join(f.temp, 'split.md'), '--defer-mcp', 'fixture');
  assert.equal(reviewedSplit.status, 0, reviewedSplit.stderr);
  assert.equal(JSON.parse(reviewedSplit.stdout).migrationStatus, 'blocked-pending-tool');
  assert.equal(JSON.parse(reviewedSplit.stdout).approval, 'not-granted');
  assert.doesNotMatch(reviewedSplit.stdout, /SYNTHETIC_PRIVATE_GUIDANCE|example/);
  assert.equal(invoke(withTool, path.join(f.temp, 'wrong-id.md'), '--defer-mcp', 'other').status, 2);
  assert.equal(fs.readFileSync(base, 'utf8'), 'SYNTHETIC_PRIVATE_GUIDANCE\n');
});

test('Codex 要求不可验证的业务 MCP 时阻塞；不将原生发现等同于 ACM 已装配', linux, (t) => {
  const f = fixture(t);
  f.policy.engines = ['codex'];
  f.policy.tools = { 'required-example': { kind: 'native-mcp', project: 'demogame', required: true } };
  assert.throws(() => f.plan('pi'), { code: 'POLICY_ENGINE' });
  const blocked = f.plan('codex');
  assert.equal(blocked.view.tools[0].status, 'declared-not-verified');
  assert.match(blocked.view.issues.join(), /必需工具/);
  assert.throws(() => f.store.apply(blocked), { code: 'PLAN_BLOCKED' });
  assert.deepEqual(f.plan('codex', 'reviewer', 'demonotes').view.tools, []);
});

test('Pi 保留现有设置和路径，仅附加批准的指令与分角色私有技能', linux, (t) => {
  const f = fixture(t);
  const reviewer = f.plan('pi');
  const dev = f.plan('pi', 'developer');
  const note = f.plan('pi', 'reviewer', 'demonotes');
  for (const plan of [reviewer, dev, note]) assert.deepEqual(plan.view.issues, []);
  assert.notEqual(reviewer.view.digest, dev.view.digest);
  assert.equal(reviewer.view.items.find((s) => s.id === 'fixture-game-check').origin, 'workspace');
  assert.equal(dev.view.items.find((s) => s.id === 'fixture-game-check').origin, 'role');
  const r = f.store.apply(reviewer);
  const args = nativeLaunchArgs(r.directory, reviewer, 'literal $(not a shell)');
  assert.equal(args.filter((a) => a === '--append-system-prompt').length, 2);
  assert.equal(args.filter((a) => a === '--skill').length, 2);
  assert.ok(args.includes(path.join(f.pi, 'APPEND_SYSTEM.md')));
  assert.ok(args.includes(path.join(r.directory, 'runtime/pi/AGENTS.md')));
  assert.ok(!args.some((a) => /^--no-/.test(a)));
  assert.equal(args.at(-1), 'literal $(not a shell)');
  assert.equal(reviewer.native.envOverrides.PI_CODING_AGENT_DIR, f.pi);
  const privateAmbient = { ...f.ambient('pi'), OPENAI_API_KEY: 'CREDENTIAL_MUST_NOT_ENTER_A_PLAN' };
  assert.doesNotMatch(JSON.stringify(prepare(f.policy, f.device, f.context('pi'), { ambient: privateAmbient })), /CREDENTIAL_MUST_NOT_ENTER_A_PLAN/);
  assert.ok(!dev.view.files.some((x) => x.name.includes('/fixture-game-check/')));
  assert.ok(note.view.files.some((x) => x.name.includes('/fixture-notes-review/')));
  assert.ok(f.store.rollback(r.id).removed);
});

test('Pi 拒绝无法盘点的扩展和包、被禁用同名及原生指令覆盖，不修改原件', linux, (t) => {
  const f = fixture(t);
  const issues = () => f.plan('pi').view.issues.join('；');
  const settings = path.join(f.pi, 'settings.json');
  const original = fs.readFileSync(settings);
  put(settings, '{"packages":["npm:uninspected-package"]}');
  assert.match(issues(), /已配置包/);
  const local = put(path.join(f.pi, 'skills', 'other-id', 'SKILL.md'), '---\nname: fixture-game-check\ndescription: disabled collision\n---\n');
  put(settings, JSON.stringify({ skills: [`-${local}`] }));
  assert.match(issues(), /已禁用.*同名/);
  fs.renameSync(path.dirname(local), path.join(f.temp, 'disabled-source'));
  fs.writeFileSync(settings, original);
  const ext = put(path.join(f.pi, 'extensions', 'fixture.js'), 'throw new Error("metadata must not execute extensions");');
  assert.match(issues(), /自定义扩展/);
  const installed = path.join(f.piHome, '.agents/skills/fixture-game-check');
  fs.symlinkSync(path.join(f.device.roots.assets, f.policy.registry['fixture-game-check'].source.path), installed, 'dir');
  const blocked = f.plan('pi').view;
  assert.equal(blocked.native.status, 'blocked');
  assert.equal(blocked.native.reuse.status, 'not-certified');
  assert.deepEqual(blocked.native.reuse.requests.find((item) => item.id === 'fixture-game-check'), { id: 'fixture-game-check',
    requested: 'explicit', literalPaths: 1, distinctResolvedSources: 1, registeredPathSeen: true, enabled: 'unknown', effectiveInvocation: 'unknown' });
  fs.renameSync(installed, path.join(f.temp, 'observed-skill'));
  const originalPath = path.join(f.temp, 'pi-settings-target');
  fs.renameSync(settings, originalPath);
  fs.symlinkSync(originalPath, settings);
  assert.equal(f.plan('pi').view.native.reuse.userSettings, 'link-not-read');
  fs.renameSync(settings, path.join(f.temp, 'pi-settings-link'));
  fs.renameSync(originalPath, settings);
  fs.renameSync(ext, path.join(f.temp, 'fixture.js'));
  put(path.join(f.work, '.pi/APPEND_SYSTEM.md'), 'NATIVE_PROJECT_APPEND');
  assert.match(issues(), /生效取决于原生信任/);
  assert.deepEqual(fs.readFileSync(settings), original);
});

test('独立 CLI 显式原生 opt-in、预览漂移、原生 argv/env 与自动清理（模拟引擎）', linux, (t) => {
  const f = fixture(t);
  const stub = put(path.join(f.temp, 'fake-pi.mjs'), `
    if (process.argv[2] === '--version') console.log('1.10.0');
    else console.log(JSON.stringify({ argv: process.argv.slice(2), root: process.env.PI_CODING_AGENT_DIR, home: process.env.HOME, cwd: process.cwd() }));`);
  f.device.engines.pi = { executable: process.execPath, nodeEntry: stub };
  fs.writeFileSync(f.devicePath, encodeToml(f.device));
  const invoke = (...extra) => spawnSync(process.execPath, [cli, 'run', '--policy', f.policyPath, '--device', f.devicePath,
    '--project', 'demogame', '--engine', 'pi', '--role', 'reviewer', '--workspace', f.work, ...extra],
  { env: f.ambient('pi'), encoding: 'utf8', timeout: 4000 });
  assert.equal(JSON.parse(invoke().stderr).error.code, 'NATIVE_OPT_IN');
  assert.equal(JSON.parse(invoke('--native', '--auth').stderr).error.code, 'NATIVE_AUTH');
  const digest = f.plan('pi').view.digest;
  const result = invoke('--native', '--expect', digest);
  assert.equal(result.status, 0, result.stderr);
  const { argv, root, home, cwd } = JSON.parse(result.stdout);
  assert.deepEqual([root, home, cwd], [f.pi, f.piHome, f.work]);
  assert.ok(argv.includes('--skill') && !argv.includes('--no-skills'));
  assert.deepEqual(fs.readdirSync(f.store.root), []);
  fs.appendFileSync(path.join(f.pi, 'settings.json'), '\n');
  assert.equal(JSON.parse(invoke('--native', '--expect', digest).stderr).error.code, 'PREVIEW_DRIFT');
});
