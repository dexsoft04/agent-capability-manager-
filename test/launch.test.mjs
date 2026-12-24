import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { encodeToml } from '../core/config.mjs';

const cli = fileURLToPath(new URL('../bin/acm.mjs', import.meta.url));
const linux = { skip: process.platform !== 'linux' };
function setup(t, { nativeSkill = true } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-generic-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const put = (name, bytes) => {
    const file = path.join(tmp, name);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, bytes, { mode: 0o600 });
    return file;
  };
  const config = put('config/config.toml', 'version = 1\n');
  const skill = path.join(tmp, 'home/.agents/skills/fixture/SKILL.md');
  if (nativeSkill) put('home/.agents/skills/fixture/SKILL.md', '---\nname: fixture\ndescription: Synthetic profile capability.\n---\n');
  const profile = put('config/profiles/foo.toml', `[[skills.config]]\npath=${JSON.stringify(skill)}\nenabled=false\n`);
  const home = path.join(tmp, 'home'), work = path.join(tmp, 'workspace'), other = path.join(work, 'child');
  fs.mkdirSync(other, { recursive: true });
  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: tmp, ACM_CONFIG_DIR: path.dirname(config) };
  const invoke = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: work, env, encoding: 'utf8', timeout: 5000 });
  const stub = put('engine.mjs', `if(process.argv[2] === '--version') console.log('codex-cli 0.178.0');
    else { console.log(JSON.stringify({argv:process.argv.slice(2), cwd:process.cwd(), home:process.env.HOME}));
      if (process.argv.includes('FIXTURE_EXIT')) process.exitCode=17; }`);
  const device = { version: 1, platform: 'linux', allowedWorkspaces: [work], engines: { codex: { executable: process.execPath, nodeEntry: stub } } };
  const authorize = () => put('config/device.toml', encodeToml(device));
  const snapshot = 'model = "native-model"\n';
  const native = put('home/.codex/config.toml', snapshot);
  put('home/.codex/dev.config.toml', 'model_reasoning_effort="medium"\n');
  return { tmp, put, work, other, home, invoke, device, authorize, native, snapshot, profile };
}
const ok = result => { assert.equal(result.status, 0, result.stderr || result.stdout); return JSON.parse(result.stdout); };
const err = (result, code) => {
  assert.equal(result.status, 2, result.stderr || result.stdout);
  assert.equal(JSON.parse(result.stderr).error.code, code);
  assert.equal(result.stdout, '');
};

test('config-only resolve/preview, logical file name, unknown names, and no authority with no device', linux, t => {
  const f = setup(t);
  assert.deepEqual(ok(f.invoke('resolve')).items, []);
  assert.equal(ok(f.invoke('preview')).executionAllowed, false);
  const foo = ok(f.invoke('preview', '--acm-profile', 'foo'));
  assert.equal(foo.context.acmProfile, 'foo');
  for (const key of ['project', 'role', 'bot', 'platform']) assert.equal(Object.hasOwn(foo.context, key), false);
  assert.equal(foo.skillConfig.profile[0].enabled, false);
  assert.equal(foo.authorization, 'not-checked');
  assert.equal(foo.digest, undefined);
  f.put('config/profiles/obsolete.json', '{"project":"unrelated"}');
  f.put('config/profiles/broken.toml', 'invalid');
  assert.deepEqual(ok(f.invoke('preview', '--acm-profile', 'foo')), foo);
  assert.deepEqual(ok(f.invoke('preview')).skillConfig.profile, []);
  err(f.invoke('registry'), 'CONFIG_MIGRATION');
  fs.copyFileSync(f.profile, path.join(path.dirname(f.profile), 'default.toml'));
  assert.deepEqual(ok(f.invoke('preview', '--acm-profile', 'default')).skillConfig, foo.skillConfig);
  fs.symlinkSync(f.profile, path.join(path.dirname(f.profile), 'alias.toml'));
  for (const name of ['missing', '../foo', 'foo.toml', '/tmp/foo', 'alias']) err(f.invoke('preview', '--acm-profile', name), 'ACM_PROFILE_SOURCE');
  err(f.invoke('--profile', 'foo', '--', 'codex'), 'DEVICE_REQUIRED');
  err(f.invoke('apply', '--engine', 'codex'), 'DEVICE_REQUIRED');
  f.put('config/profiles/foo.json', '{"project":"legacy"}');
  err(f.invoke('preview', '--acm-profile', 'foo'), 'CONFIG_MIGRATION');
});

test('standard launch: default, named and copied; native argv stays ordered and opaque after native --', linux, t => {
  const f = setup(t);
  f.authorize();
  assert.deepEqual(ok(f.invoke('--', 'codex')), { argv: [], cwd: f.work, home: f.home });
  const raw = ['-p', 'dev', '--model', 'two words', '--', 'text with spaces', '--', '--dangerously-bypass-hook-trust', ''];
  const named = ok(f.invoke('--profile', 'foo', '--', 'codex', ...raw));
  assert.deepEqual(named.argv.slice(-raw.length), raw);
  assert.equal(named.argv[0], '--no-daemon');
  assert.match(named.argv[2], /^skills\.config=/);
  const pass = ['--profile=dev', '--no-alt-screen', 'a b'];
  assert.deepEqual(ok(f.invoke('--', 'codex', ...pass)).argv, pass);
  fs.copyFileSync(f.profile, path.join(path.dirname(f.profile), 'copied.toml'));
  assert.deepEqual(ok(f.invoke('--profile', 'copied', '--', 'codex', ...raw)), named);
  assert.equal(f.invoke('--', 'codex', '--', 'FIXTURE_EXIT').status, 17);
  assert.deepEqual(ok(f.invoke('--', 'codex')).argv, []);
  assert.equal(fs.readFileSync(f.native, 'utf8'), f.snapshot);
  assert.ok(fs.readdirSync(f.tmp).filter(n => n.startsWith('acm-sessions-'))
    .every(n => fs.readdirSync(path.join(f.tmp, n)).length === 0));
});

test('the standard dsh entry can reach its existing headless single-prompt adapter', linux, t => {
  const f = setup(t, { nativeSkill: false });
  const stub = f.put('dsh-stub.mjs', "if(process.argv[2] === '--version') console.log('0.3.0-rc.3');" +
    "else console.log(JSON.stringify(process.argv.slice(2)));");
  f.device.engines.dsh = { executable: process.execPath, nodeEntry: stub };
  f.authorize();
  const text = 'Synthetic headless prompt';
  const legacy = ok(f.invoke('run', '--engine', 'dsh', '--allow-limited', '--', text));
  const standard = ok(f.invoke('--allow-limited', '--', 'dsh', text));
  assert.deepEqual(standard.slice(0, 3), ['--profile', 'headless', '--patch']);
  assert.deepEqual(standard.slice(4), legacy.slice(4));
  assert.deepEqual(standard.slice(4), ['--', text]);
  err(f.invoke('--allow-limited', '--', 'dsh'), 'PROMPT_REQUIRED');
  err(f.invoke('--allow-limited', '--', 'dsh', '--no-sandbox'), 'ENGINE_ARGS');
  err(f.invoke('--allow-limited', '--', 'dsh', text, 'extra'), 'ENGINE_ARGS');
});

test('argv policy rejects unknown or conflicting options and does not widen operator grants', linux, t => {
  const f = setup(t);
  f.authorize();
  err(f.invoke('--'), 'LAUNCH_SYNTAX');
  const unknown = f.invoke('--', 'acm-nonexistent-launch-fixture');
  assert.equal(unknown.status, 127);
  assert.equal(JSON.parse(unknown.stderr).error.code, 'PROGRAM_NOT_FOUND');
  err(f.invoke('--profile', 'missing', '--', 'codex'), 'ACM_PROFILE_SOURCE');
  err(f.invoke('--workspace', f.other, '--', 'codex'), 'WORKSPACE_MISMATCH');
  for (const args of [['-C', f.other], ['--cloud'], ['--remote=unix:///tmp/other'], ['-csomething=true'], ['--ignore-user-config'],
    ['--dangerously-bypass-hook-trust'], ['--dangerously-bypass-approvals-and-sandbox'], ['resume', '--last'], ['--unknown-option'],
    ['-p', 'dev', '--profile', 'dev']]) err(f.invoke('--profile', 'foo', '--', 'codex', ...args), 'ENGINE_ARGS');
  f.device.acmProfiles = { foo: [f.other] };
  f.authorize();
  err(f.invoke('--profile', 'foo', '--', 'codex'), 'ACM_PROFILE_WORKSPACE');
  const fromWorkspace = f.put('workspace/config.toml', 'version=1\n');
  err(f.invoke('--policy', fromWorkspace, '--device', path.join(f.tmp, 'config/device.toml'), '--', 'codex'), 'CONFIG_TRUST');
  f.device.engines.codex.nodeEntry = f.put('workspace/entry.mjs', 'throw Error("Must not run")\n');
  f.authorize();
  err(f.invoke('--', 'codex'), 'CONFIG_TRUST');
});

test('legacy Bot override/selector and legacy scoped Profile get diagnostics, not a broadened selection', linux, t => {
  const f = setup(t);
  f.put('config/profiles/old.toml', 'version=1\nproject="legacy"\nroles=["restricted"]\n');
  err(f.invoke('preview', '--acm-profile', 'old'), 'ACM_PROFILE_SOURCE');
  f.put('config/profiles/old.toml', '[bots.old]\nany="disabled"\n');
  err(f.invoke('preview', '--acm-profile', 'old'), 'BOT_MIGRATION');
  f.put('config/config.toml', 'version=1\n[bots.old]\nany="disabled"\n');
  err(f.invoke('preview'), 'BOT_MIGRATION');
});
