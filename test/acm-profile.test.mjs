import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { encodeToml, loadPolicy, readUserConfig, resolveSelection } from '../core/config.mjs';
import { nativeLaunchArgs } from '../core/native.mjs';
import { prepare } from '../core/plan.mjs';
import { SessionStore } from '../core/store.mjs';
import { nativeFixture, put } from '../scripts/native-fixture.mjs';

const cli = fileURLToPath(new URL('../bin/acm.mjs', import.meta.url));
const converter = fileURLToPath(new URL('../scripts/migrate-acm-config.mjs', import.meta.url));
const linux = { skip: process.platform !== 'linux' };
function fixture(t) {
  const f = nativeFixture(fs.mkdtempSync(path.join(os.tmpdir(), 'acm-switch-')));
  t.after(() => fs.rmSync(f.temp, { recursive: true, force: true }));
  const root = path.join(f.temp, 'operator-config'), src = path.join(f.config.roots.assets, 'Skills/personal');
  const policy = { version: 1, engines: ['codex'], registry: {}, projects: { mcbeam: {}, notebook: {} }, bots: { terminal: {} }, roles: ['developer', 'reviewer'],
    skills: { config: [{ path: '@library/repo-practices/SKILL.md', enabled: true }] } };
  const device = { version: 1, platform: 'linux', roots: { library: src }, workspaces: { mcbeam: [f.work], notebook: [f.notebook] },
    acmProfiles: { coding: [f.work], reading: [f.work] }, engines: {} };
  fs.mkdirSync(root, { mode: 0o700 });
  fs.mkdirSync(path.join(root, 'profiles'), { mode: 0o700 });
  const privateFile = (name, data) => { const file = put(path.join(root, name), data); fs.chmodSync(file, 0o600); return file; };
  const configFile = privateFile('config.toml', '# Shared config only when no ACM Profile is selected.\n' + encodeToml(policy));
  const deviceFile = privateFile('device.toml', encodeToml(device));
  const file = (id, data) => privateFile('profiles/' + id + '.toml', data);
  file('coding', 'version=1\nproject="mcbeam"\nroles=["developer", "reviewer"]\ndefaultRole="developer"\n');
  file('reading', 'version=1\nproject="notebook"\nroles=["reviewer"]\ndefaultRole="reviewer"\n\n[[skills.config]]\npath="@library/repo-practices/SKILL.md"\nenabled=false\n');
  const env = { ...f.ambient('codex'), ACM_CONFIG_DIR: root };
  const invoke = (action, ...args) => spawnSync(process.execPath, [cli, action, ...(args.includes('--workspace') ? [] : ['--workspace', f.work]), '--engine', 'codex', '--bot', 'terminal', ...args],
    { env, encoding: 'utf8', timeout: 6500 });
  return { ...f, root, src, policy, device, configFile, deviceFile, file, env, invoke };
}
const view = (r) => { assert.equal(r.status, 0, r.stderr || r.stdout); return JSON.parse(r.stdout); };
const error = (r, which) => { assert.equal(r.status, 2); assert.equal(JSON.parse(r.stderr).error.code, which); };

test('TOML comment, arrays, location, duplicate keys and explicit legacy diagnostic', linux, t => {
  const f = fixture(t);
  assert.deepEqual(readUserConfig(f.configFile, 'policy').roles, ['developer', 'reviewer']);
  const duplicate = put(path.join(f.root, 'duplicate.toml'), '# Test\nversion=1\nversion=2\n');
  assert.throws(() => readUserConfig(duplicate, 'device'), { code: 'CONFIG_DUPLICATE', message: /第 3 行/ });
  const broken = put(path.join(f.root, 'broken.toml'), 'x=3\nitems=[x]\n');
  assert.throws(() => readUserConfig(broken, 'policy'), { code: 'CONFIG_TOML', message: /第 2 行/ });
  error(f.invoke('preview', '--project', 'mcbeam', '--device', path.join(f.root, 'old.json')), 'CONFIG_MIGRATION');
  f.file('missing-key', 'version=1\nroles=["reviewer"]\n');
  error(f.invoke('preview', '--acm-profile', 'missing-key'), 'ACM_PROFILE_SOURCE');
  f.file('bad-id', 'version=1\nid="other"\nproject="mcbeam"\n');
  error(f.invoke('preview', '--acm-profile', 'bad-id'), 'ACM_PROFILE_SOURCE');
  // Unselected malformed files cannot affect the shared-only launch.
  assert.equal(view(f.invoke('preview', '--project', 'mcbeam')).context.project, 'mcbeam');
});

test('same-workspace ACM switching, TOML copy without automatic permission, independent Codex -p and rollback', linux, t => {
  const f = fixture(t);
  const shared = view(f.invoke('preview', '--project', 'mcbeam'));
  assert.equal(shared.native.skillConfig[0].origin, 'config.toml');
  assert.equal(shared.native.skillConfig[0].action, 'inherited');
  const coding = view(f.invoke('preview', '--acm-profile', 'coding'));
  const reading = view(f.invoke('preview', '--acm-profile', 'reading'));
  assert.deepEqual([coding.context.acmProfile, coding.context.role], ['coding', 'developer']);
  assert.deepEqual([reading.workspace, reading.context.project, reading.context.role], [coding.workspace, 'notebook', 'reviewer']);
  assert.equal(reading.native.skillConfig[0].origin, 'profiles/reading.toml');
  assert.equal(reading.native.skillConfig[0].action, 'session-disabled');
  assert.equal(view(f.invoke('preview', '--acm-profile', 'coding')).digest, coding.digest);
  error(f.invoke('preview', '--acm-profile', 'reading', '--project', 'mcbeam'), 'ACM_PROFILE');
  error(f.invoke('preview', '--acm-profile', 'reading', '--role', 'developer'), 'ACM_PROFILE_ROLE');
  error(f.invoke('preview', '--acm-profile', 'absent'), 'ACM_PROFILE_SOURCE');
  error(f.invoke('preview', '--acm-profile', 'reading', '--workspace', f.notebook), 'ACM_PROFILE_WORKSPACE');
  error(f.invoke('preview', '--project', 'notebook'), 'WORKSPACE_MISMATCH');
  fs.copyFileSync(path.join(f.root, 'profiles/coding.toml'), path.join(f.root, 'profiles/copied.toml'));
  error(f.invoke('preview', '--acm-profile', 'copied'), 'ACM_PROFILE_WORKSPACE');
  f.device.acmProfiles.copied = [f.work];
  fs.writeFileSync(f.deviceFile, encodeToml(f.device));
  assert.equal(view(f.invoke('preview', '--acm-profile', 'copied')).context.project, coding.context.project);
  put(path.join(f.codex, 'independent.config.toml'), 'model_reasoning_effort="low"\n');
  const integrated = view(f.invoke('preview', '--acm-profile', 'reading', '-p', 'independent'));
  assert.equal(integrated.native.engineOption.profile, 'independent');
  assert.notEqual(integrated.digest, reading.digest);
  const a = view(f.invoke('apply', '--acm-profile', 'coding', '--expect', coding.digest));
  const b = view(f.invoke('apply', '--acm-profile', 'reading', '-p', 'independent', '--expect', integrated.digest));
  const store = new SessionStore(f.temp);
  assert.notEqual(a.id, b.id);
  assert.equal(store.verify(a.id).context.acmProfile, 'coding');
  assert.equal(store.verify(b.id).context.acmProfile, 'reading');
  const { policy } = loadPolicy(f.configFile, { profile: 'reading' });
  const native = prepare(policy, f.device, { engine: 'codex', bot: 'terminal', acmProfile: 'reading', codexProfile: 'independent', workspace: f.work }, { ambient: f.env });
  assert.deepEqual(nativeLaunchArgs(b.directory, native).slice(0, 3), ['--no-daemon', '--profile', 'independent']);
  store.rollback(b.id);
  assert.equal(store.verify(a.id).context.acmProfile, 'coding');
  store.rollback(a.id);
});

test('native TOML path layering deduplicates canonical sources and does not relax either engine metadata', linux, t => {
  const f = fixture(t), original = path.join(f.src, 'repo-practices', 'SKILL.md');
  // The same source by absolute path and ACM root-relative path is one entry across layers.
  f.file('reading', `version=1\nproject="notebook"\n[[skills.config]]\npath=${JSON.stringify(original)}\nenabled=false\n`);
  assert.equal(view(f.invoke('preview', '--acm-profile', 'reading')).native.skillConfig.length, 1);
  f.policy.skills.config.push({ path: original, enabled: false });
  fs.writeFileSync(f.configFile, encodeToml(f.policy));
  error(f.invoke('preview', '--project', 'mcbeam'), 'SKILL_CONFIG_DUPLICATE');
  f.policy.skills.config.pop();
  fs.writeFileSync(f.configFile, encodeToml(f.policy));
  const body = fs.readFileSync(original, 'utf8');
  fs.writeFileSync(original, body.replace('---\nname:', '---\nuser-invocable: false\nname:'));
  assert.equal(view(f.invoke('preview', '--project', 'mcbeam')).native.skillConfig[0].claudeCode['user-invocable'], false);
  fs.writeFileSync(original, body.replace('---\nname:', '---\ndisable-model-invocation: true\nname:'));
  assert.match(JSON.parse(f.invoke('preview', '--project', 'mcbeam').stdout).issues.join(), /限制缺失/);
  const sidecar = put(path.join(f.src, 'repo-practices', 'agents/openai.yaml'), 'policy:\n  allow_implicit_invocation: false\n');
  assert.equal(view(f.invoke('preview', '--project', 'mcbeam')).native.skillConfig[0].codex.allowImplicitInvocation, false);
  fs.writeFileSync(sidecar, 'policy:\n  allow_implicit_invocation: true\n');
  assert.match(JSON.parse(f.invoke('preview', '--project', 'mcbeam').stdout).issues.join(), /不一致/);
  fs.appendFileSync(path.join(f.codex, 'config.toml'), `\n[[skills.config]]\npath=${JSON.stringify(original)}\nenabled=false\n`);
  assert.match(JSON.parse(f.invoke('preview', '--project', 'mcbeam').stdout).issues.join(), /不会重新启用/);
});

test('relative skills.config is anchored at the shared config, not cwd or profiles/', linux, t => {
  const f = fixture(t), source = path.join(f.root, 'local-assets/copy-fixture/SKILL.md');
  put(source, '---\nname: copy-fixture\ndescription: Local fixture.\n---\n');
  fs.symlinkSync(path.dirname(source), path.join(f.home, '.agents/skills/copy-fixture'), 'dir');
  f.policy.skills.config = [{ path: 'local-assets/copy-fixture/SKILL.md', enabled: true }];
  fs.writeFileSync(f.configFile, encodeToml(f.policy));
  f.file('reading', 'version=1\nproject="notebook"\n[[skills.config]]\npath="local-assets/copy-fixture/SKILL.md"\nenabled=false\n');
  const plan = view(f.invoke('preview', '--acm-profile', 'reading'));
  assert.deepEqual(plan.native.skillConfig.map(({ id, origin, enabled }) => [id, origin, enabled]), [['copy-fixture', 'profiles/reading.toml', false]]);
  fs.symlinkSync(f.src, path.join(f.root, 'redirect'), 'dir');
  f.policy.skills.config = [{ path: 'redirect/repo-practices/SKILL.md', enabled: true }];
  fs.writeFileSync(f.configFile, encodeToml(f.policy));
  error(f.invoke('preview', '--project', 'mcbeam'), 'SKILL_CONFIG');
});

test('stable-key layer replaces only named values and keeps shared siblings', () => {
  const base = { version: 1, registry: Object.fromEntries(['first','second'].map(id => [id, { description: id, source: { root: 'asset', path: id } }])),
    engines: ['codex'], defaults: { first: 'universal', second: 'explicit' }, projects: { demo: {} }, bots: { terminal: {} },
    acmProfiles: { tuned: { project: 'demo', layer: { defaults: { first: 'disabled' } } } } };
  const device = { version: 1, platform: 'linux', roots: {}, workspaces: {} };
  const context = { engine: 'codex', bot: 'terminal' };
  const modes = (value) => value.items.map(item => item.mode);
  assert.deepEqual(modes(resolveSelection(base, device, { ...context, acmProfile: 'tuned' })), ['disabled', 'explicit']);
  assert.deepEqual(modes(resolveSelection(base, device, { ...context, project: 'demo' })), ['universal', 'explicit']);
});

test('one-time JSON conversion roundtrips shared choice and does not create device permission', linux, t => {
  const f = fixture(t);
  const old = put(path.join(f.temp, 'old.json'), JSON.stringify({ ...f.policy, acmProfiles: { coding: { project: 'mcbeam', defaultRole: 'developer' } } }));
  const target = path.join(f.temp, 'new');
  assert.equal(spawnSync(process.execPath, [converter, 'policy', old, target]).status, 0);
  const { policy } = loadPolicy(path.join(target, 'config.toml'), { profile: 'coding' });
  const expected = JSON.parse(fs.readFileSync(old, 'utf8'));
  assert.deepEqual(policy, expected);
  assert.deepEqual(resolveSelection(policy, f.device, { acmProfile: 'coding', engine: 'codex', bot: 'terminal' }),
    resolveSelection(expected, f.device, { acmProfile: 'coding', engine: 'codex', bot: 'terminal' }));
  assert.ok(!fs.existsSync(path.join(target, 'device.toml')));
  assert.equal(spawnSync(process.execPath, [converter, 'policy', old, target]).status, 2);
});
