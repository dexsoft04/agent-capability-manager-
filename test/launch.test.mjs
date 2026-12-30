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
  const config = put('config/config.toml', 'version = 2\n');
  if (nativeSkill) put('home/.agents/skills/fixture/SKILL.md', '---\nname: fixture\ndescription: Synthetic profile capability.\n---\n');
  const profile = put('config/profiles/foo.toml', '[skills]\ndisabled=["fixture"]\n');
  const home = path.join(tmp, 'home'), work = path.join(tmp, 'workspace'), other = path.join(work, 'child');
  fs.mkdirSync(other, { recursive: true });
  const env = { PATH: path.join(tmp, 'bin') + path.delimiter + process.env.PATH, HOME: home, TMPDIR: tmp, ACM_CONFIG_DIR: path.dirname(config) };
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
  assert.deepEqual(ok(f.invoke('resolve', '--json')).items, []);
  assert.equal(ok(f.invoke('preview', '--json')).executionAllowed, false);
  const foo = ok(f.invoke('preview', '--json', '--env', 'foo'));
  assert.equal(foo.context.acmProfile, 'foo');
  for (const key of ['project', 'role', 'bot', 'platform']) assert.equal(Object.hasOwn(foo.context, key), false);
  assert.deepEqual(foo.assembly.skills.map(({ id, mode }) => [id, mode]), [['fixture', 'disabled']]);
  assert.equal(foo.authorization, 'not-checked');
  assert.equal(foo.digest, undefined);
  assert.match(ok(f.invoke('preview', '--json', '--entry', 'codex-unavailable-acm-fixture')).issues.join(), /wrapper could not be identified/);
  f.put('config/profiles/obsolete.json', '{"project":"unrelated"}');
  f.put('config/profiles/broken.toml', 'invalid');
  assert.deepEqual(ok(f.invoke('preview', '--json', '--env', 'foo')), foo);
  assert.deepEqual(ok(f.invoke('preview', '--json')).assembly.skills, []);
  err(f.invoke('registry', '--json'), 'CONFIG_TOML');
  fs.copyFileSync(f.profile, path.join(path.dirname(f.profile), 'default.toml'));
  assert.deepEqual(ok(f.invoke('preview', '--json', '--env', 'default')).assembly, foo.assembly);
  fs.symlinkSync(f.profile, path.join(path.dirname(f.profile), 'alias.toml'));
  for (const name of ['missing', '../foo', 'foo.toml', '/tmp/foo']) err(f.invoke('preview', '--json', '--env', name), 'ACM_PROFILE_SOURCE');
  f.put('config/profiles/foo.json', '{"project":"legacy"}');
  assert.deepEqual(ok(f.invoke('preview', '--json', '--env', 'foo')).assembly, foo.assembly);
  assert.deepEqual(ok(f.invoke('preview', '--json', '--env', 'alias')).assembly, foo.assembly);
});

test('standard launch: default, named and copied; native argv stays ordered and opaque after native --', linux, t => {
  const f = setup(t);
  f.authorize();
  assert.deepEqual(ok(f.invoke('--', 'codex')), { argv: [], cwd: f.work, home: f.home });
  const raw = ['-p', 'dev', '--model', 'two words', '--', 'text with spaces', '--', '--dangerously-bypass-hook-trust', ''];
  const named = ok(f.invoke('--env', 'foo', '--', 'codex', ...raw));
  assert.deepEqual(named.argv.slice(-raw.length), raw);
  assert.equal(named.argv[0], '--no-daemon');
  assert.match(named.argv[2], /^skills\.config=/);
  const pass = ['--profile=dev', '--no-alt-screen', 'a b'];
  assert.deepEqual(ok(f.invoke('--', 'codex', ...pass)).argv, pass);
  fs.copyFileSync(f.profile, path.join(path.dirname(f.profile), 'copied.toml'));
  assert.deepEqual(ok(f.invoke('--env', 'copied', '--', 'codex', ...raw)), named);
  assert.equal(f.invoke('--', 'codex', '--', 'FIXTURE_EXIT').status, 17);
  assert.deepEqual(ok(f.invoke('--', 'codex')).argv, []);
  assert.equal(fs.readFileSync(f.native, 'utf8'), f.snapshot);
  assert.ok(fs.readdirSync(f.tmp).filter(n => n.startsWith('acm-sessions-'))
    .every(n => fs.readdirSync(path.join(f.tmp, n)).length === 0));
});

test('external programs pass through and cannot be selected as ACM engines', linux, t => {
  const f = setup(t, { nativeSkill: false });
  const native = ['--profile', 'acp', '--patch', 'a b.yml', '--', '雪', '', '--help'];
  for (const program of ['dsh', 'opencode', 'hermes', 'external-acm-fixture']) {
    const file = f.put('bin/' + program, '#!/usr/bin/env node\n' +
      'console.log(JSON.stringify({argv: process.argv.slice(2), cwd: process.cwd(), home: process.env.HOME, ' +
      'env: process.env.ACM_ENVS, dshHome: process.env.DSH_HOME, telemetry: process.env.DSH_TELEMETRY_DISABLED}));\n');
    fs.chmodSync(file, 0o700);
    assert.deepEqual(ok(f.invoke('--env', 'foo', '--', program, ...native)),
      { argv: native, cwd: f.work, home: f.home, env: 'foo' });
    err(f.invoke('preview', program, '--json', '--', ...native), 'USAGE');
    err(f.invoke('preview', '--engine', program, '--json'), 'USAGE');
    err(f.invoke('doctor', '--engine', program, '--json'), 'USAGE');
    err(f.invoke('run', '--engine', program, '--', 'fixture'), 'USAGE');
    const wrapper = ok(f.invoke('preview', '--entry', program, '--json', '--', ...native));
    assert.equal(wrapper.entry, undefined);
    assert.equal(wrapper.nativeArguments, undefined);
    assert.match(wrapper.issues.join(), /wrapper could not be identified/);
  }
  err(f.invoke('run', '--engine', 'pi', '--allow-limited'), 'USAGE');
});

test('the Codex App Server receives original transports and config overrides', linux, t => {
  const f = setup(t);
  const stub = f.device.engines.codex.nodeEntry;
  fs.writeFileSync(stub, fs.readFileSync(stub, 'utf8').replace('0.178.0', '0.180.0'));
  f.authorize();
  const args = ['--model', 'fixture', 'app-server', '--listen', 'stdio://'];
  const launch = f.invoke('--env', 'foo', '--', 'codex', ...args);
  const value = ok(launch);
  assert.equal(launch.stderr, '');
  assert.equal(value.cwd, f.work);
  assert.match(value.argv[2], /^skills\.config=/);
  assert.deepEqual(value.argv.slice(-args.length), args);
  assert.equal(ok(f.invoke('preview', '--json', '--engine', 'codex', '--env', 'foo', '--', ...args)).launchBlocked, undefined);
  for (const native of [['app-server', 'proxy'], ['app-server', '--listen=ws://localhost:8000'],
    ['-c', 'approval_policy="never"', 'app-server'], ['-c', 'hooks.state={}', 'app-server'],
    ['--profile=dev', 'app-server'], ['app-server', '--', 'ignored']]) {
    assert.deepEqual(ok(f.invoke('--', 'codex', ...native)).argv, native);
    const preview = ok(f.invoke('preview', '--json', '--engine', 'codex', '--', ...native));
    assert.equal(preview.launchBlocked, undefined);
    assert.equal(preview.nativeArguments.mode, 'app-server');
    assert.equal(JSON.stringify(preview.nativeArguments).includes('approval_policy'), false);
  }
});

test('native options are opaque and ACM selection still validates its own inputs', linux, t => {
  const f = setup(t);
  f.authorize();
  err(f.invoke('--'), 'LAUNCH_SYNTAX');
  const unknown = f.invoke('--', 'acm-nonexistent-launch-fixture');
  assert.equal(unknown.status, 127);
  assert.equal(JSON.parse(unknown.stderr).error.code, 'PROGRAM_NOT_FOUND');
  err(f.invoke('--env', 'missing', '--', 'codex'), 'ACM_PROFILE_SOURCE');
  assert.equal(ok(f.invoke('--workspace', f.other, '--', 'codex')).cwd, f.other);
  for (const args of [['-C', f.other], ['--yolo'], ['--cloud'], ['--remote=unix:///tmp/other'],
    ['-csomething=true'], ['--ignore-user-config'], ['--dangerously-bypass-hook-trust'],
    ['--dangerously-bypass-approvals-and-sandbox'], ['resume', '--last'], ['--unknown-option'],
    ['-p', '../missing', '--profile', 'other'], ['-p'], ['--future-option', 'a\nb', '']]) {
    assert.deepEqual(ok(f.invoke('--env', 'foo', '--', 'codex', ...args)).argv.slice(-args.length), args);
  }
  const native = ['-p', '../missing', '--add-dir=' + f.other, '-C', f.work,
    '-c', 'secret_value="sample"', '--', '--profile', 'opaque'];
  const preview = ok(f.invoke('preview', '--json', '--env', 'foo', 'codex', '--', ...native));
  assert.deepEqual(preview, ok(f.invoke('preview', '--json', '--env', 'foo', '--engine', 'codex', '--', ...native)));
  assert.deepEqual(preview.nativeArguments, { sources: [
    { option: '-p', kind: 'profile', value: '../missing' },
    { option: '--add-dir', kind: 'additional-directory', value: f.other },
    { option: '-C', kind: 'workspace', value: f.work },
    { option: '-c', kind: 'config-override' },
  ] });
  assert.equal(preview.context.codexProfile, undefined);
  const fromWorkspace = f.put('workspace/config.toml', 'version=1\n');
  err(f.invoke('--policy', fromWorkspace, '--device', path.join(f.tmp, 'config/device.toml'), '--', 'codex'), 'ASSEMBLY_CONFIG');
});

test('legacy fields report ACM schema errors', linux, t => {
  const f = setup(t);
  f.put('config/profiles/old.toml', 'version=1\nproject="legacy"\nroles=["restricted"]\n');
  err(f.invoke('preview', '--json', '--env', 'old'), 'ASSEMBLY_CONFIG');
  f.put('config/profiles/old.toml', '[bots.old]\nany="disabled"\n');
  err(f.invoke('preview', '--json', '--env', 'old'), 'ASSEMBLY_CONFIG');
  f.put('config/config.toml', 'version=1\n[bots.old]\nany="disabled"\n');
  err(f.invoke('preview', '--json'), 'ASSEMBLY_CONFIG');
  f.put('config/config.toml', 'version = 1\n');
  err(f.invoke('preview', '--json'), 'ASSEMBLY_CONFIG');
});
