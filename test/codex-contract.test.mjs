import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { nativeLaunchArgs } from '../core/native.mjs';
import { availableAcmProfiles, prepare } from '../core/plan.mjs';
import { resolveSelection } from '../core/config.mjs';
import { run } from '../core/run.mjs';
import { SessionStore } from '../core/store.mjs';
import { nativeFixture, put } from '../scripts/native-fixture.mjs';

const linux = { skip: process.platform !== 'linux' };
function setup(t) {
  const f = nativeFixture(fs.mkdtempSync(path.join(os.tmpdir(), 'acm-parity-test-')));
  t.after(() => fs.rmSync(f.temp, { recursive: true, force: true }));
  const business = { projects: ['demogame'], sourceRoot: 'skill-catalog', selected: ['fixture-repo-review', 'fixture-game-check'],
    visible: ['fixture-repo-review', 'native-codex-keep'], explicit: ['fixture-game-check', 'fixture-notes-review'], disabled: ['native-codex-disabled'],
    nativeHooks: [], agents: [], workflows: [], mcp: [] };
  const policy = { version: 1, registry: {}, projects: { demogame: {} }, roles: ['reviewer'], engines: ['codex'], codexContracts: { business } };
  const device = { version: 1, platform: 'linux', roots: { 'skill-catalog': path.join(f.device.roots.assets, 'Skills/personal') },
    workspaces: { demogame: [f.work] } };
  const ctx = f.context('codex');
  const ambient = f.ambient('codex');
  return { ...f, business, policy, device, ctx, ambient, plan: () => prepare(policy, device, ctx, { ambient }), store: new SessionStore(f.temp) };
}

test('Codex equality contract authenticates the chosen installed source and never changes the catalog', linux, t => {
  const f = setup(t), plan = f.plan();
  const oldConfig = fs.readFileSync(path.join(f.codex, 'config.toml'), 'utf8');
  assert.deepEqual(plan.view.issues, []);
  assert.equal(plan.view.native.contract.skillsStatus, 'matched-static');
  assert.deepEqual(plan.view.native.contract.verified, { visible: f.business.visible, explicit: f.business.explicit, disabled: f.business.disabled });
  const session = f.store.apply(plan);
  assert.deepEqual(nativeLaunchArgs(session.directory, plan), []);
  assert.equal(f.store.rollback(session.id).removed, true);
  assert.equal(fs.readFileSync(path.join(f.codex, 'config.toml'), 'utf8'), oldConfig);
  assert.ok(!fs.readdirSync(f.codex).some(name => name.endsWith('.config.toml')));
});

test('Codex parity sees protected-state/source/drift but will not cut extras or lift disabled rules', linux, async t => {
  const f = setup(t);
  const extra = put(path.join(f.home, '.agents/skills/extra-user/SKILL.md'), '---\nname: extra-user\ndescription: Unmanaged.\n---\n');
  assert.deepEqual(f.plan().view.native.contract.extras, ['extra-user']);
  assert.equal(f.plan().view.native.status, 'blocked');
  assert.ok(fs.existsSync(extra));
  fs.renameSync(path.dirname(extra), path.join(f.temp, 'extra-user'));
  const repoCopy = put(path.join(f.work, 'Skills/personal/fixture-repo-review/SKILL.md'), '---\nname: fixture-repo-review\ndescription: Wrong origin.\n---\n');
  f.device.roots['skill-catalog'] = path.dirname(path.dirname(repoCopy));
  assert.match(f.plan().view.issues.join(), /不能来自受管项目/);
  f.device.roots['skill-catalog'] = path.join(f.config.roots.assets, 'Skills/personal');
  delete f.business.disabled;
  assert.throws(() => f.plan(), /disabled/);
  f.business.disabled = [];
  f.business.visible.push('native-codex-disabled');
  const wrong = f.plan();
  assert.match(wrong.view.issues.join(), /实际状态 disabled/);
  assert.ok(!nativeLaunchArgs(f.temp, wrong).some(arg => arg.startsWith('skills.config')));
  await assert.rejects(run(f.policy, f.device, f.ctx, { store: f.store, ambient: f.ambient }), { code: 'PLAN_BLOCKED' });
});

test('explicit audit policy cannot fall back to a generic profile or workspace grant', linux, t => {
  const f = setup(t);
  f.policy.acmProfiles = { audit: { project: 'demogame', roles: ['reviewer'], defaultRole: 'reviewer' }, vague: {} };
  assert.throws(() => resolveSelection(f.policy, undefined, { engine: 'codex', acmProfile: 'vague' }), /迁移 Profile 需要绑定/);
  delete f.policy.acmProfiles.vague;
  assert.throws(() => resolveSelection(f.policy, undefined, { engine: 'codex' }), { code: 'CODEX_AUDIT_SCOPE' });
  f.device.allowedWorkspaces = [f.work];
  const context = { ...f.ctx, project: undefined, acmProfile: 'audit' };
  assert.throws(() => prepare(f.policy, f.device, context, { ambient: f.ambient }), { code: 'ACM_PROFILE_WORKSPACE' });
  f.device.acmProfiles = { audit: [f.work] };
  assert.equal(prepare(f.policy, f.device, context, { ambient: f.ambient }).view.native.contract.id, 'business');
  assert.throws(() => prepare(f.policy, f.device, { ...context, role: 'default' }, { ambient: f.ambient }), { code: 'ACM_PROFILE_ROLE' });
  const other = path.join(f.temp, 'other-project');
  fs.mkdirSync(other);
  f.policy.projects.other = {};
  f.business.projects.push('other');
  f.device.workspaces.other = [other];
  f.device.acmProfiles.audit.push(other);
  assert.throws(() => prepare(f.policy, f.device, { ...context, workspace: other }, { ambient: f.ambient }), { code: 'WORKSPACE_MISMATCH' });
  assert.ok(!availableAcmProfiles(f.policy, f.device, other).length);
});

test('Codex audit counts explicit directory aliases once and rejects independent project sources or alias rules', linux, t => {
  const f = setup(t);
  const id = 'fixture-game-check';
  const original = path.join(f.device.roots['skill-catalog'], id);
  const projectSkills = path.join(f.work, '.agents/skills');
  const alias = path.join(projectSkills, id);
  fs.mkdirSync(projectSkills, { recursive: true });
  fs.symlinkSync(original, alias, 'dir');
  const matched = f.plan().view.native.contract;
  assert.equal(matched.skillsStatus, 'matched-static');
  assert.deepEqual(matched.sameOriginProjectAliases, [id]);
  assert.deepEqual(matched.verified.explicit, f.business.explicit);
  const config = path.join(f.codex, 'config.toml');
  const originalConfig = fs.readFileSync(config, 'utf8');
  fs.appendFileSync(config, `\n[[skills.config]]\npath=${JSON.stringify(path.join(alias, 'SKILL.md'))}\nenabled=false\n`);
  assert.match(f.plan().view.issues.join(), /个人\/项目同名/);
  fs.writeFileSync(config, originalConfig);
  fs.renameSync(alias, path.join(f.temp, 'former-project-alias'));
  fs.mkdirSync(alias);
  fs.symlinkSync(path.join(original, 'SKILL.md'), path.join(alias, 'SKILL.md'));
  assert.match(f.plan().view.issues.join(), /个人\/项目同名/);
});

test('Hooks, MCP and workflow state are explicit evidence, not a route around runtime approval', linux, async t => {
  const f = setup(t);
  const hook = put(path.join(f.codex, 'hooks/unsafe_fixture.py'), 'raise RuntimeError("Never execute a fixture hook")\n');
  const hooks = { PreToolUse: [{ hooks: [{ type: 'command', command: `python3 '${hook}' UNREPORTED_HOOK_ARGUMENT` }] }] };
  put(path.join(f.codex, 'hooks.json'), JSON.stringify({ hooks }));
  const config = path.join(f.codex, 'config.toml');
  fs.appendFileSync(config, '\n[mcp_servers.sample_mcp]\ncommand = "never-executed"\n[mcp_servers.sample_mcp.env]\nMARKER="UNREPORTED_PRIVATE_CONFIG_VALUE"\n');
  f.business.nativeHooks = [{ event: 'PreToolUse', path: 'hooks/unsafe_fixture.py', count: 1 }];
  f.business.workflows = ['shared/example/README.md'];
  f.business.agents = ['agents/example.toml'];
  f.business.projectMcp = { demogame: ['sample_mcp'] };
  put(path.join(f.codex, 'shared/example/README.md'), 'Mock workflow only.\n');
  const view = f.plan().view;
  const evidence = view.native.contract;
  assert.equal(evidence.skillsStatus, 'matched-static');
  assert.equal(evidence.hooks[0].status, 'named-references-match');
  assert.equal(evidence.workflows[0].status, 'file-present-not-executed');
  assert.equal(evidence.agents[0].status, 'file-not-found');
  assert.equal(evidence.mcp[0].status, 'configured-not-connected');
  assert.doesNotMatch(JSON.stringify(view), /UNREPORTED_|never-executed/);
  assert.equal(view.native.status, 'blocked');
  await assert.rejects(run(f.policy, f.device, f.ctx, { store: f.store, ambient: f.ambient }), { code: 'PLAN_BLOCKED' });
  put(path.join(f.codex, 'hooks.json'), '{"hooks": {}}');
  fs.appendFileSync(config, `\n[[hooks.PreToolUse]]\n[[hooks.PreToolUse.hooks]]\ntype="command"\ncommand=${JSON.stringify(hooks.PreToolUse[0].hooks[0].command)}\n`);
  const inline = f.plan().view.native.contract.hooks[0];
  assert.equal(inline.json, 0);
  assert.equal(inline.inline, 1);
  assert.equal(inline.status, 'named-references-match');
});
