import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { nativeLaunchArgs } from '../core/native.mjs';
import { prepare } from '../core/plan.mjs';
import { SessionStore } from '../core/store.mjs';
import { nativeFixture, put } from '../scripts/native-fixture.mjs';

const cli = fileURLToPath(new URL('../bin/acm.mjs', import.meta.url));
const linux = { skip: process.platform !== 'linux' };
function fixture(t) {
  const f = nativeFixture(fs.mkdtempSync(path.join(os.tmpdir(), 'acm-native-test-')));
  t.after(() => fs.rmSync(f.temp, { recursive: true, force: true }));
  const prepareFor = (engine, role, project) => prepare(f.policy, f.device, f.context(engine, role, project), { ambient: f.ambient(engine) });
  return { ...f, plan: prepareFor, store: new SessionStore(f.temp) };
}

test('Codex 复用既有来源，只追加会话级已登记个人禁用；独立状态根与角色并发回滚', linux, (t) => {
  const f = fixture(t);
  const base = path.join(f.codex, 'config.toml');
  fs.appendFileSync(base, '\n[mcp_servers.never-copy]\ncommand = "/bin/true"\n[mcp_servers.never-copy.env]\nPASSWORD = "PASSWORD_MUST_NOT_LEAVE_NATIVE_CONFIG"\n');
  const original = fs.readFileSync(base, 'utf8');
  const plans = [f.plan('codex'), f.plan('codex', 'developer'), f.plan('codex', 'reviewer', 'notebook')];
  assert.equal(plans[2].native.envOverrides.CODEX_HOME, f.notebookCodex);
  const sessions = plans.map((plan) => f.store.apply(plan, { expect: plan.view.digest }));
  assert.equal(new Set(sessions.map((s) => s.id)).size, 3);
  const args = sessions.map(({ directory }, i) => nativeLaunchArgs(directory, plans[i]));
  assert.ok(args[0].includes('microbeam') && !args[2].includes('microbeam'));
  for (const argv of args) {
    assert.ok(argv.some((arg) => arg.startsWith('skills.config=') && arg.includes('native-codex-disabled')));
    assert.doesNotMatch(argv.join('\n'), /NEVER|PASSWORD|mcp_servers|sandbox_mode|approval_policy|hooks/);
  }
  assert.doesNotMatch(args[0].find((arg) => arg.startsWith('skills.config=')), /gameplay-e2e-testing/);
  assert.match(args[1].find((arg) => arg.startsWith('skills.config=')), /gameplay-e2e-testing/);
  assert.ok(plans.every((p) => p.view.files.every((x) => !x.name.endsWith('SKILL.md') && !x.name.endsWith('config.toml'))));
  for (const { id } of sessions) assert.equal(f.store.rollback(id).removed, true);
  assert.equal(fs.readFileSync(base, 'utf8'), original);
});

test('Codex HOME 下的工作区认得同一用户层；命名原生指令不写进计划或 argv', linux, (t) => {
  const f = fixture(t);
  const workspace = path.join(f.home, 'worktrees', 'microbeam');
  fs.mkdirSync(workspace, { recursive: true });
  f.device.workspaces.mcbeam = [workspace];
  f.device.aliases['mcbeam-main'] = workspace;
  put(path.join(f.codex, 'microbeam.config.toml'), 'developer_instructions="NATIVE_VALUE_MUST_NOT_BE_EXPORTED"\n');
  const ctx = { ...f.context('codex'), workspace };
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
  assert.deepEqual(argv.slice(0, 3), ['--no-daemon', '-p', 'microbeam']);
  assert.ok(!argv.some((arg) => arg.startsWith('developer_instructions=')));
  assert.equal(f.store.rollback(applied.id).removed, true);
  fs.mkdirSync(path.join(workspace, '.codex'));
  fs.symlinkSync(path.join(f.codex, 'config.toml'), path.join(workspace, '.codex/config.toml'));
  assert.match(prepare(policy, device, ctx, { ambient: f.ambient('codex') }).view.issues.join(), /项目或系统配置层/);
});

test('Codex 缺 profile、指令重叠、原生禁用、作用面冲突及同名都拒绝，且不退回隔离', linux, (t) => {
  const f = fixture(t);
  const named = path.join(f.codex, 'microbeam.config.toml');
  fs.renameSync(named, `${named}.missing`);
  const errors = () => f.plan('codex').view.issues.join('；');
  assert.match(errors(), /缺少或无法读取/);
  put(named, 'developer_instructions = "NATIVE_PLATFORM_MARKER"');
  assert.match(errors(), /已有 developer_instructions/);
  put(named, 'model_reasoning_effort = "low"');
  const base = path.join(f.codex, 'config.toml');
  const original = fs.readFileSync(base, 'utf8');
  const nativePath = path.join(f.home, '.agents/skills/gameplay-e2e-testing/SKILL.md');
  fs.appendFileSync(base, `\n[[skills.config]]\npath=${JSON.stringify(nativePath)}\nenabled=false\n`);
  assert.match(errors(), /原生禁用/);
  fs.writeFileSync(base, original);
  put(path.join(f.work, '.agents/skills/other-id/SKILL.md'), '---\nname: gameplay-e2e-testing\ndescription: collision\n---\n');
  assert.match(errors(), /同名来源不明/);
  put(path.join(f.work, '.codex/config.toml'), 'approval_policy="never"');
  const blocked = f.plan('codex');
  assert.match(blocked.view.issues.join('；'), /项目或系统配置层/);
  assert.equal(blocked.view.native.status, 'blocked');
  assert.throws(() => f.store.apply(blocked), { code: 'PLAN_BLOCKED' });
});

test('Pi 保留现有设置和路径，仅附加批准的指令与分角色私有技能', linux, (t) => {
  const f = fixture(t);
  const reviewer = f.plan('pi');
  const dev = f.plan('pi', 'developer');
  const note = f.plan('pi', 'reviewer', 'notebook');
  for (const plan of [reviewer, dev, note]) assert.deepEqual(plan.view.issues, []);
  assert.notEqual(reviewer.view.digest, dev.view.digest);
  assert.equal(reviewer.view.items.find((s) => s.id === 'gameplay-e2e-testing').origin, 'workspace');
  assert.equal(dev.view.items.find((s) => s.id === 'gameplay-e2e-testing').origin, 'role');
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
  assert.ok(!dev.view.files.some((x) => x.name.includes('/gameplay-e2e-testing/')));
  assert.ok(note.view.files.some((x) => x.name.includes('/notebook-review/')));
  assert.ok(f.store.rollback(r.id).removed);
});

test('Pi 拒绝无法盘点的扩展和包、被禁用同名及原生指令覆盖，不修改原件', linux, (t) => {
  const f = fixture(t);
  const issues = () => f.plan('pi').view.issues.join('；');
  const settings = path.join(f.pi, 'settings.json');
  const original = fs.readFileSync(settings);
  put(settings, '{"packages":["npm:uninspected-package"]}');
  assert.match(issues(), /已配置包/);
  const local = put(path.join(f.pi, 'skills', 'other-id', 'SKILL.md'), '---\nname: gameplay-e2e-testing\ndescription: disabled collision\n---\n');
  put(settings, JSON.stringify({ skills: [`-${local}`] }));
  assert.match(issues(), /已禁用.*同名/);
  fs.renameSync(path.dirname(local), path.join(f.temp, 'disabled-source'));
  fs.writeFileSync(settings, original);
  const ext = put(path.join(f.pi, 'extensions', 'fixture.js'), 'throw new Error("metadata must not execute extensions");');
  assert.match(issues(), /自定义扩展/);
  const installed = path.join(f.piHome, '.agents/skills/gameplay-e2e-testing');
  fs.symlinkSync(path.join(f.device.roots.assets, f.policy.registry['gameplay-e2e-testing'].source.path), installed, 'dir');
  const blocked = f.plan('pi').view;
  assert.equal(blocked.native.status, 'blocked');
  assert.equal(blocked.native.reuse.status, 'not-certified');
  assert.deepEqual(blocked.native.reuse.requests.find((item) => item.id === 'gameplay-e2e-testing'), { id: 'gameplay-e2e-testing',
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
  fs.writeFileSync(f.devicePath, JSON.stringify(f.device));
  const invoke = (...extra) => spawnSync(process.execPath, [cli, 'run', '--policy', f.policyPath, '--device', f.devicePath,
    '--project', 'mcbeam', '--bot', 'terminal', '--engine', 'pi', '--role', 'reviewer', '--workspace', f.work, ...extra],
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