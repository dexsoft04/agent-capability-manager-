import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { launchBanner } from '../core/launch-output.mjs';

const entry = process.env.ACM_PROJECT_TEST_ENTRY;
const cli = fileURLToPath(new URL('../bin/acm.mjs', import.meta.url));
const linux = { skip: process.platform !== 'linux' };

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'acm-project-env-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, 'project', 'nested');
  const home = path.join(root, 'home');
  const config = path.join(root, 'config');
  const device = path.join(root, 'device.toml');
  for (const folder of [cwd, home, config]) fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const env = { HOME: home, USERPROFILE: home, ACM_CONFIG_DIR: config, ACM_DEVICE_FILE: device,
    PATH: path.dirname(process.execPath) + path.delimiter + (process.platform === 'win32' ? process.env.PATH : '/usr/bin:/bin'),
    ...(process.platform === 'win32' && { SystemRoot: process.env.SystemRoot }) };
  function put(relative, data, mode = 0o600) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, data, { mode });
    return file;
  }
  function invoke(args, overrides = {}) {
    return spawnSync(entry ?? process.execPath, entry ? args : [cli, ...args], {
      cwd, env: { ...env, ...overrides }, encoding: 'utf8', timeout: 10000,
    });
  }
  function json(args, overrides) {
    const run = invoke(args, overrides);
    assert.equal(run.status, 0, run.stderr || run.stdout);
    assert.equal(run.stderr, '');
    return JSON.parse(run.stdout);
  }
  put('config/config.toml', 'version = 2\n[launch.env]\nEXAMPLE_MODE = "common"\nEXAMPLE_COMMON = "retained"\n');
  put('config/profiles/example-dev.toml', '[launch.env]\nEXAMPLE_MODE = "dev"\nEXAMPLE_DEV = "retained"\n');
  put('config/profiles/example-game.toml', '[launch.env]\nEXAMPLE_MODE = "game"\n');
  return { root, cwd, home, config, env, put, invoke, json };
}

const observe = ['--', process.execPath, '-e', `console.log(JSON.stringify([
  process.env.EXAMPLE_MODE, process.env.EXAMPLE_ORIGIN, process.env.EXAMPLE_DEV, process.env.EXAMPLE_COMMON,
]))`];

test('named includes load transitively, preserve local overrides and coalesce explicit repeats', t => {
  const f = fixture(t);
  f.put('config/profiles/feature.toml', 'include = ["another"]\n[skills]\nvisible = ["skill-a"]\n');
  f.put('config/profiles/another.toml', '[skills]\nvisible = ["skill-b"]\n');
  f.put('config/profiles/platform.toml', 'include = ["feature", "empty"]\n[skills]\nexplicit = ["skill-b"]\n');
  f.put('config/profiles/empty.toml', 'description = "A selectable increment"\n');
  const run = envs => f.json(['preview', '--env', envs, '--json']);
  const one = run('platform');
  assert.deepEqual(one.selection.resolvedEnvs, ['another', 'feature', 'empty', 'platform']);
  assert.deepEqual(run('empty,feature,platform,another').assembly, one.assembly);
  assert.deepEqual(one.assembly.skills.map(({ id, mode }) => [id, mode]), [['skill-a', 'visible'], ['skill-b', 'explicit']]);
  f.put('config/profiles/empty.toml', '[skills]\nvisible = ["skill-c"]\n');
  assert.deepEqual(run('platform').assembly.skills.map(({ id }) => id), ['skill-a', 'skill-b', 'skill-c']);
  f.put('config/profiles/another.toml', 'include = ["nonexistent"]\n');
  assert.match(f.invoke(['preview', '--env', 'platform', '--json']).stderr, /does not exist: nonexistent/);
  f.put('config/profiles/another.toml', 'include = ["platform"]\n');
  assert.match(f.invoke(['preview', '--env', 'platform', '--json']).stderr, /include cycle/);
});

test('the nearest dotenv wins without merging, and CLI selection does not skip dotenv variables', t => {
  const f = fixture(t);
  const inherited = { ACM_ENVS: 'example-dev', EXAMPLE_ORIGIN: 'process' };
  assert.deepEqual(f.json(observe, inherited), ['dev', 'process', 'retained', 'retained']);
  const parent = f.put('project/.env', 'ACM_ENVS=example-game\nEXAMPLE_ORIGIN=parent\n');
  assert.deepEqual(f.json(observe, inherited), ['game', 'parent', null, 'retained']);
  assert.equal(f.json(['preview', '--json'], inherited).selection.dotenvPath, parent);
  const nearest = f.put('project/nested/.env', 'ACM_ENVS=example-dev, example-game\n');
  assert.deepEqual(f.json(observe, inherited), ['game', 'process', 'retained', 'retained']);
  assert.deepEqual(f.json(['--env', 'example-game,example-dev', '--env', 'example-game', ...observe], inherited),
    ['game', 'process', 'retained', 'retained']);
  assert.deepEqual(f.json(['--env', 'example-dev', ...observe], inherited), ['dev', 'process', 'retained', 'retained']);
  fs.unlinkSync(parent);
  fs.writeFileSync(nearest, 'ACM_ENVS=\nexport EXAMPLE_ORIGIN="leaf # literal"\n');
  assert.deepEqual(f.json(observe, inherited), ['common', 'leaf # literal', null, 'retained']);
  fs.writeFileSync(nearest, 'EXAMPLE_ORIGIN=only-child\n');
  assert.deepEqual(f.json(observe, inherited), ['dev', 'only-child', 'retained', 'retained']);
  fs.unlinkSync(nearest);
  assert.deepEqual(f.json(observe), ['common', null, null, 'retained']);
});

test('Git worktrees inherit only the selector from an outer dotenv', t => {
  const f = fixture(t);
  const parent = f.put('.env', 'ACM_ENVS=example-game\nEXAMPLE_ORIGIN=outside\n');
  assert.deepEqual(f.json(observe), ['game', 'outside', null, 'retained']);
  fs.mkdirSync(path.join(f.root, 'project/.git'));
  assert.deepEqual(f.json(observe), ['game', null, null, 'retained']);
  fs.rmdirSync(path.join(f.root, 'project/.git'));
  f.put('project/.git', 'gitdir: ../meta/worktrees/fixture\n');
  assert.equal(f.json(['preview', '--json']).selection.dotenvPath, parent);
  const selector = ['--', process.execPath, '-p', 'JSON.stringify(process.env.ACM_ENVS)'];
  assert.equal(f.json(selector), 'example-game');
  assert.equal(f.json(['--env', 'example-dev', ...selector]), 'example-dev');
  const rootFile = f.put('project/.env', 'ACM_ENVS=example-dev\n');
  assert.equal(f.json(['preview', '--json']).selection.dotenvPath, rootFile);
});

test('launch banners add a second stderr line for known sizes and quiet takes precedence over force', t => {
  const f = fixture(t);
  const version = f.invoke(['--version']);
  assert.equal(version.status, 0, version.stderr);
  assert.equal(version.stderr, '');
  assert.match(version.stdout, /^\d+\.\d+\.\d+[^\r\n]*\n$/);
  const banner = `▶ acm(${version.stdout.trim()})`;
  const file = f.put('project/.env', 'ACM_ENVS=example-game\nEXAMPLE_TOKEN=fixture-secret\n');
  const cmd = ['--', process.execPath, '-e', 'console.log("native")'];
  assert.equal(f.invoke(cmd).stderr, '');
  const force = { ACM_BANNER: '1' };
  const forced = f.invoke(cmd, force);
  assert.equal(forced.stdout, 'native\n');
  assert.equal(forced.stderr, `${banner} env=example-game (${file})\n`);
  assert.equal(f.invoke(['--env', 'example-dev,example-game', ...cmd], force).stderr,
    `${banner} env=example-dev,example-game (--env, .env ${file})\n`);
  assert.equal(f.invoke(['--quiet', ...cmd], force).stderr, '');
  assert.equal(f.invoke(cmd, { ...force, ACM_QUIET: '1' }).stderr, '');
  fs.writeFileSync(file, 'ACM_ENVS=\n');
  assert.equal(f.invoke(cmd, force).stderr, `${banner} env=none\n`);
  fs.unlinkSync(file);
  assert.equal(f.invoke(cmd, force).stderr, '');
  assert.equal(f.invoke(cmd, { ...force, ACM_ENVS: '' }).stderr, '');
  assert.equal(f.invoke(cmd, { ...force, ACM_ENVS: 'example-dev' }).stderr, `${banner} env=example-dev (ACM_ENVS)\n`);
  assert.equal(f.invoke(['--env', 'example-dev', ...cmd], force).stderr, `${banner} env=example-dev (--env)\n`);
  const lines = [];
  const tty = { stdin: { isTTY: true }, stdout: { isTTY: true }, stderr: { isTTY: true, write: line => lines.push(line) } };
  const selection = { names: ['example-dev'], dotenvPath: '/safe\nescape/.env', source: 'cli' };
  for (const [engine, args] of [['pi', ['--mode', 'rpc']], ['pi', ['--mode=json']], ['claude', ['-p']],
    ['claude', ['--print']], ['codex', ['-c', 'disable_paste_burst=true', 'app-server']]]) {
    assert.equal(launchBanner(engine, args, selection, false, {}, tty), undefined);
  }
  launchBanner('codex', ['-p', 'dev'], selection, false, {}, tty)();
  assert.deepEqual(lines, [`${banner} env=example-dev (--env, .env /safe\\u{a}escape/.env) native=[-p=dev]\n`]);
  launchBanner('codex', [], selection, false, {}, tty)({ skills: { visible: 5, byOrigin: {
    self: { visible: 2 }, 'third-party': { visible: 0 }, plugin: { visible: 2 }, official: { visible: 1 },
  } }, mcp: { servers: 2 }, contextBytes: 9400 });
  assert.equal(lines.at(-1), `${banner} env=example-dev (--env, .env /safe\\u{a}escape/.env)\n` +
    '▶ skills 5 (self 2 · plugin 2 · official 1) · mcp 2 · ctx ~9.4 KB\n');
});

test('JSON preview labels ordered selections and conflicting IDs without printing variable values', t => {
  const f = fixture(t);
  f.put('config/profiles/example-dev.toml', '[skills]\nvisible=["fixture"]\n[hooks]\nenabled=["TestHook"]\n' +
    '[launch.env]\nEXAMPLE_MODE="fixture-dev-value"\n');
  f.put('config/profiles/example-game.toml', '[skills]\ndisabled=["fixture"]\n[hooks]\ndisabled=["TestHook"]\n' +
    '[launch.env]\nEXAMPLE_MODE="fixture-game-value"\n');
  const processPreview = f.json(['preview', '--json'], { ACM_ENVS: 'example-dev' });
  assert.deepEqual(processPreview.selection.envs, [{ name: 'example-dev', source: 'process' }]);
  const file = f.put('project/.env', 'ACM_ENVS=example-dev,example-game\nEXAMPLE_TOKEN=fixture-private-value\n');
  const raw = f.invoke(['preview', '--json']);
  assert.equal(raw.status, 0, raw.stderr);
  assert.doesNotMatch(raw.stdout, /fixture-(?:dev|game|private)-value/);
  const preview = JSON.parse(raw.stdout);
  assert.equal(preview.selection.dotenvPath, file);
  assert.deepEqual(preview.selection.envs, ['example-dev', 'example-game'].map(name => ({ name, source: 'dotenv' })));
  assert.deepEqual(preview.selection.conflicts, [
    ...[['skills', 'fixture'], ['hooks', 'TestHook']].map(([kind, name]) => ({ kind, name, from: 'example-dev', to: 'example-game' })),
    { kind: 'launch.env', name: 'EXAMPLE_MODE', from: null, to: 'example-dev' },
    { kind: 'launch.env', name: 'EXAMPLE_MODE', from: 'example-dev', to: 'example-game' },
  ]);
  assert.deepEqual(preview.assembly.skills, [{ id: 'fixture', mode: 'disabled', origin: 'unknown' }]);
  assert.deepEqual(preview.assembly.hooks.selection, [{ id: 'TestHook', mode: 'disabled' }]);
  assert.ok(preview.launchVariables.some(row => row.name === 'EXAMPLE_TOKEN' && row.source === 'dotenv'));
  const reversed = f.json(['preview', '--env', 'example-game', '--env', 'example-dev', '--json']);
  assert.deepEqual(reversed.selection.envs, ['example-game', 'example-dev'].map(name => ({ name, source: 'cli' })));
  assert.deepEqual(reversed.assembly.skills, [{ id: 'fixture', mode: 'visible', origin: 'unknown' }]);
});

test('unknown selections fail closed while diagnostics only identify valid env names', t => {
  const f = fixture(t);
  const file = f.put('project/.env', 'ACM_ENVS=example-dev,example-missing\nEXAMPLE_TOKEN=fixture-private-value\n');
  for (const args of [observe, ['preview', '--json'], ['--', 'pi']]) {
    const result = f.invoke(args);
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, '');
    assert.deepEqual(JSON.parse(result.stderr), { error: { code: 'ACM_PROFILE_SOURCE', message: 'ACM env does not exist: example-missing.' } });
  }
  fs.writeFileSync(file, 'ACM_ENVS=example-dev,invalid/fixture-private-value\n');
  const invalid = f.invoke(observe);
  assert.equal(invalid.status, 2);
  assert.doesNotMatch(invalid.stderr, /fixture-private-value/);
  assert.equal(JSON.parse(invalid.stderr).error.code, 'ACM_PROFILE_SOURCE');
  assert.equal(f.json(['--env', 'example-game', ...observe])[0], 'game');
  assert.equal(f.json(['--help', '--json']).schemaVersion, 1);
});

test('dotenv overrides an agent-key reference before authorization and remains scoped to descendants', linux, t => {
  const f = fixture(t);
  f.put('config/profiles/example-dev.toml', '[launch.env]\nEXAMPLE_TOKEN={ agent_key = "env/fixture" }\n');
  const file = f.put('project/.env', 'ACM_ENVS=example-dev\nEXAMPLE_TOKEN="fixture-dotenv-only"\n');
  const inherited = { EXAMPLE_TOKEN: 'fixture-parent-value' };
  const subprocess = 'test "$EXAMPLE_TOKEN" = fixture-dotenv-only';
  for (const shell of ['sh', 'bash', 'zsh']) {
    const result = f.invoke(['--', shell, '-c', `sh -c '${subprocess.replaceAll("'", "'\\''")}'`], inherited);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout + result.stderr, '');
  }
  assert.ok(f.json(['preview', '--json']).launchVariables.some(row => row.name === 'EXAMPLE_TOKEN' && row.source === 'dotenv'));
  fs.writeFileSync(file, 'ACM_ENVS=example-dev\n');
  const unavailable = f.invoke(['--', '/bin/sh', '-c', 'test -z "$EXAMPLE_TOKEN"'], inherited);
  assert.equal(unavailable.status, 0, unavailable.stderr);
  f.put('device.toml', 'version=1\nplatform="linux"\n[launchAgentKeys]\nEXAMPLE_TOKEN="env/fixture"\n');
  f.put('home/.local/bin/agent-key', '#!/bin/sh\n[ "$*" = "--strict env/fixture" ] || exit 90\nprintf fixture-fake-kee-pass\n', 0o700);
  const secret = f.invoke(['--', '/bin/sh', '-c', 'test "$EXAMPLE_TOKEN" = fixture-fake-kee-pass'], inherited);
  assert.equal(secret.status, 0, secret.stderr);
  assert.equal(secret.stdout + secret.stderr, '');
  assert.equal(inherited.EXAMPLE_TOKEN, 'fixture-parent-value');
});

test('bare Codex, Pi and Claude still start natively with zero config and dotenv values', linux, t => {
  const f = fixture(t);
  for (const engine of ['codex', 'pi', 'claude']) {
    f.put(`native-bin/${engine}`, '#!/bin/sh\n[ "$1" = validate ] && [ "$EXAMPLE_PROBE" = "fixture" ] && exit 37\nexit 81\n', 0o700);
  }
  f.put('project/.env', 'EXAMPLE_PROBE=fixture\n');
  const env = { ACM_CONFIG_DIR: undefined, ACM_DEVICE_FILE: undefined,
    PATH: path.join(f.root, 'native-bin') + path.delimiter + f.env.PATH };
  for (const engine of ['codex', 'pi', 'claude']) {
    const result = f.invoke(['--', engine, 'validate'], env);
    assert.equal(result.status, 37, result.stderr);
    assert.equal(result.stdout + result.stderr, '');
  }
  assert.deepEqual(fs.readdirSync(f.home), []);
});

test('native discovery paths derived from a dotenv value are redacted in preview', linux, t => {
  const f = fixture(t);
  const nativeRoot = path.join(f.home, 'fixture-private-native-root');
  fs.mkdirSync(nativeRoot, { mode: 0o700 });
  f.put('project/.env', `ACM_ENVS=example-dev\nCODEX_HOME=${nativeRoot}\n`);
  f.put('config/profiles/example-dev.toml', '[skills]\ndisabled=["fixture"]\n');
  const preview = f.invoke(['preview', '--engine', 'codex', '--json']);
  assert.equal(preview.status, 0, preview.stderr || preview.stdout);
  assert.doesNotMatch(preview.stdout + preview.stderr, /fixture-private-native-root/);
  const data = JSON.parse(preview.stdout);
  assert.ok(data.issues.some(issue => issue.includes('fixture')));
  assert.equal(data.native.root, '${CODEX_HOME}');
  assert.ok(data.launchVariables.some(row => row.name === 'CODEX_HOME' && row.source === 'dotenv'));
});

test('the Unix exec bridge transfers large project values without exposing transport variables', linux, t => {
  const f = fixture(t);
  f.put('project/.env', `EXAMPLE_FIRST=${'a'.repeat(70000)}\nEXAMPLE_SECOND=${'b'.repeat(70000)}\n` +
    'ACM_PROGRAM_LAUNCH_INTERNAL=fixture-project-value\n');
  const child = ['--', process.execPath, '-e', `const env = process.env;
    console.log(JSON.stringify([env.EXAMPLE_FIRST.length, env.EXAMPLE_SECOND.length,
      env.ACM_PROGRAM_LAUNCH_INTERNAL === 'fixture-project-value',
      Object.keys(env).filter(key => key.startsWith('ACM_PROGRAM_LAUNCH_INTERNAL_')).sort(),
    ]));`];
  assert.deepEqual(f.json(child, { ACM_PROGRAM_LAUNCH_INTERNAL_0: 'fixture-inherited-value' }),
    [70000, 70000, true, ['ACM_PROGRAM_LAUNCH_INTERNAL_0']]);
});
