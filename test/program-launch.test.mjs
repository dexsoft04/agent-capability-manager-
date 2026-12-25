import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { windowsNpmEntry } from '../core/windows-npm.mjs';
import { encodeToml } from '../core/config.mjs';

const cli = process.env.ACM_PROGRAM_TEST_CLI ?? fileURLToPath(new URL('../bin/acm.mjs', import.meta.url));
const linux = { skip: process.platform !== 'linux' };
const windows = { skip: process.platform !== 'win32' };
const argvFixture = ['space and "quotes"', 'a\\', '雪', '', '--', '\$(literal);&|'];

function fixture(t) {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'acm-program-')));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  function put(relative, content, mode = 0o600) {
    const file = path.join(folder, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, content, { mode });
    return file;
  }
  const common = put('config/config.toml', 'version = 2\n[hooks]\nrequire_native = true\n[skills]\nvisible = ["fixture"]\n' +
    '[launch.env]\nACM_MODE = "common"\nACM_COMMON = "retained"\n');
  put('config/profiles/named.toml', '[launch.env]\nACM_MODE = "named"\nACM_LITERAL = "$HOME \\u2603"\n');
  put('config/profiles/unrelated.toml', 'invalid');
  const target = put('work with spaces/inspect argv.cjs', `
    const fs = require('node:fs');
    const {execFileSync} = require('node:child_process');
    const report = {
      argv: process.argv.slice(2), cwd: process.cwd(), mode: process.env.ACM_MODE, common: process.env.ACM_COMMON,
      literal: process.env.ACM_LITERAL, inherited: process.env.ACM_CALLER, input: fs.readFileSync(0, 'utf8'),
      nested: execFileSync(process.execPath, ['-e', 'console.log(process.env.ACM_MODE)'], {encoding: 'utf8'}).trim()
    };
    console.log(JSON.stringify(report));
    console.error('fixture-stderr');
    process.exitCode = 37;
  `);
  const cwd = path.dirname(target);
  const home = path.join(folder, 'home');
  const device = path.join(folder, 'device.toml');
  fs.mkdirSync(home, { mode: 0o700 });
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TMP: folder, TMPDIR: folder,
    HOME: home, USERPROFILE: home, ACM_CONFIG_DIR: path.dirname(common), ACM_DEVICE_FILE: device,
    ACM_CALLER: 'ambient', [process.platform === 'win32' ? 'Acm_Mode' : 'ACM_MODE']: 'parent',
  };
  const options = { cwd, env, encoding: 'utf8', timeout: 10000 };
  const invoke = (args, opts) => spawnSync(process.execPath, [cli, ...args], { ...options, ...opts });
  return { folder, home, cwd, put, common, target, device, invoke, env, options };
}

test('ordinary executable inherits cwd and streams, and overlays only the selected ACM env', t => {
  const f = fixture(t);
  for (const [flags, mode, literal] of [[[], 'common', undefined], [['--env', 'named'], 'named', '$HOME ☃']]) {
    const result = f.invoke([...flags, '--', process.execPath, f.target, ...argvFixture], { input: 'fixture-stdin' });
    assert.equal(result.status, 37, result.stderr);
    assert.equal(result.stderr.trim(), 'fixture-stderr');
    assert.deepEqual(JSON.parse(result.stdout), {
      argv: argvFixture, cwd: f.cwd, mode, common: 'retained', ...(literal !== undefined && { literal }),
      inherited: 'ambient', input: 'fixture-stdin', nested: mode,
    });
  }
  const outside = spawnSync(process.execPath, [f.target], { ...f.options, input: '' });
  const report = JSON.parse(outside.stdout);
  assert.equal(report.mode, 'parent');
  assert.equal(report.common, undefined);
});

test('rejects malformed launches, unknown names and absent targets without falling back', t => {
  const f = fixture(t);
  for (const [args, code, status] of [
    [['--'], 'LAUNCH_SYNTAX', 2],
    [['--', '', 'sh'], 'LAUNCH_SYNTAX', 2],
    [['--', '-invalid'], 'LAUNCH_SYNTAX', 2],
    [['--env', 'missing', '--', process.execPath], 'ACM_PROFILE_SOURCE', 2],
    [['--env', '../named', '--', process.execPath], 'ACM_PROFILE_SOURCE', 2],
    [['--workspace', f.cwd, '--', process.execPath], 'LAUNCH_SYNTAX', 2],
    [['--', 'acm-missing-launch-test-program'], 'PROGRAM_NOT_FOUND', 127],
  ]) {
    const result = f.invoke(args);
    assert.equal(result.status, status, result.stderr);
    assert.equal(JSON.parse(result.stderr).error.code, code);
    assert.equal(result.stdout, '');
  }
  f.put('config/profiles/collision.toml', '[launch.env]\nAcm_Mode = "case conflict"\n');
  const collision = f.invoke(['--env', 'collision', '--', process.execPath, '-e', 'console.log(process.env.Acm_Mode)']);
  assert.equal(collision.status, 0, collision.stderr);
  assert.equal(collision.stdout.trim(), 'case conflict');
});

test('missing configuration is normal, and a named ACM env can exist by itself', t => {
  const f = fixture(t);
  const env = { ...f.env };
  delete env.ACM_CONFIG_DIR;
  delete env.ACM_DEVICE_FILE;
  const report = f.invoke(['--', process.execPath, f.target], { env, input: '' });
  assert.equal(report.status, 37, report.stderr);
  assert.equal(JSON.parse(report.stdout).mode, 'parent');
  assert.equal(JSON.parse(report.stdout).common, undefined);
  assert.deepEqual(fs.readdirSync(f.home), []);
  const missing = f.invoke(['--env', 'missing', '--', process.execPath], { env });
  assert.equal(JSON.parse(missing.stderr).error.code, 'ACM_PROFILE_SOURCE');
  const emptyRoot = path.join(f.home, '.agents', 'acm');
  fs.mkdirSync(emptyRoot, { recursive: true, mode: 0o700 });
  const unconfigured = f.invoke(['--', process.execPath, f.target], { env, input: '' });
  assert.equal(unconfigured.status, 37, unconfigured.stderr);
  assert.equal(JSON.parse(unconfigured.stdout).mode, 'parent');
  assert.deepEqual(fs.readdirSync(emptyRoot), []);

  const named = f.put('only-named/profiles/custom.toml', '[launch.env]\nACM_MODE = "named-alone"\n');
  env.ACM_CONFIG_DIR = path.dirname(path.dirname(named));
  const baseline = f.invoke(['--', process.execPath, f.target], { env, input: '' });
  assert.equal(JSON.parse(baseline.stdout).mode, 'parent');
  const selected = f.invoke(['--env', 'custom', '--', process.execPath, f.target], { env, input: '' });
  assert.equal(selected.status, 37, selected.stderr);
  assert.equal(JSON.parse(selected.stdout).mode, 'named-alone');
  assert.deepEqual(fs.readdirSync(env.ACM_CONFIG_DIR), ['profiles']);
  f.put('only-named/config.toml', 'broken=[');
  for (const flags of [[], ['--env', 'custom']]) {
    const invalid = f.invoke([...flags, '--', process.execPath], { env });
    assert.equal(JSON.parse(invalid.stderr).error.code, 'CONFIG_TOML');
  }
});

test('bare engines without ACM assembly use the native executable without probes or grants', t => {
  const f = fixture(t);
  const env = { ...f.env };
  delete env.ACM_CONFIG_DIR;
  delete env.ACM_DEVICE_FILE;
  const bin = path.join(f.folder, 'native-bin');
  fs.mkdirSync(bin);
  env.PATH = bin + path.delimiter + env.PATH;
  const probe = f.put('engine-probe.cjs', `
    if (process.argv[2] !== 'fixture' || process.argv[3] !== '') process.exit(88);
    console.log(process.env.ACM_MODE);
    process.exitCode = 29;
  `);
  for (const engine of ['codex', 'pi', 'claude']) {
    if (process.platform === 'win32') fs.copyFileSync(process.execPath, path.join(bin, engine + '.exe'));
    else fs.symlinkSync(process.execPath, path.join(bin, engine));
    const result = f.invoke(['--', engine, probe, 'fixture', ''], { env });
    assert.equal(result.status, 29, result.stderr);
    assert.equal(result.stdout.trim(), 'parent');
  }
  assert.deepEqual(fs.readdirSync(f.home), []);

  f.put('no-common/profiles/solo.toml', '[launch.env]\nACM_MODE = "solo"\n');
  env.ACM_CONFIG_DIR = path.join(f.folder, 'no-common');
  const selected = f.invoke(['--env', 'solo', '--', 'codex', probe, 'fixture', ''], { env });
  assert.equal(selected.status, 29, selected.stderr);
  assert.equal(selected.stdout.trim(), 'solo');
  f.put('no-common/profiles/managed.toml', '[skills]\nvisible = ["fixture"]\n');
  const managed = f.invoke(['--env', 'managed', '--', 'codex', probe, 'fixture', ''], { env });
  assert.equal(managed.status, 29, managed.stderr);
  assert.equal(managed.stdout.trim(), 'parent');
  f.put('no-common/config.toml', 'version = 2\n');
  const empty = f.invoke(['--', 'pi', probe, 'fixture', ''], { env });
  assert.equal(empty.status, 29, empty.stderr);
  f.put('no-common/config.toml', 'broken=[');
  const invalid = f.invoke(['--', 'claude', probe, 'fixture', ''], { env });
  assert.equal(JSON.parse(invalid.stderr).error.code, 'CONFIG_TOML');
});

test('Linux shells and external CLI use the same env, and executable lookup follows its PATH', linux, t => {
  const f = fixture(t);
  for (const shell of ['zsh', 'sh', 'bash']) {
    const args = [...(shell === 'zsh' ? ['-f'] : []), '-c',
      'printf "%s\\n" "$ACM_MODE" "$1" "$PWD"', '_', argvFixture[0]];
    const result = f.invoke(['--env', 'named', '--', shell, ...args]);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout.trimEnd().split('\n'), ['named', argvFixture[0], f.cwd]);
  }
  const ordinary = f.invoke(['--', 'printenv', 'ACM_MODE']);
  assert.equal(ordinary.status, 0, ordinary.stderr);
  assert.equal(ordinary.stdout.trim(), 'common');
  const marker = f.put('tools with spaces/acm-path-test', '#!/bin/sh\nprintf "%s" "$ACM_MODE"\n', 0o700);
  f.put('config/profiles/path-test.toml', `[launch.env]\nPATH = ${JSON.stringify(path.dirname(marker))}\n`);
  assert.equal(f.invoke(['--env', 'path-test', '--', 'acm-path-test']).stdout, 'common');
  const invalid = f.put('not-executable', 'some text\n', 0o700);
  const failure = f.invoke(['--', invalid]);
  assert.equal(failure.status, 126, failure.stderr);
  assert.equal(JSON.parse(failure.stderr).error.code, 'PROGRAM_EXEC');
});

test('Linux keeps the executable PID and delivers SIGINT directly', { ...linux, timeout: 10000 }, async t => {
  const f = fixture(t);
  const child = spawn(process.execPath, [cli, '--', process.execPath, '-e',
    'console.log(process.pid); setInterval(() => {}, 1000);'],
  { ...f.options, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  const exited = once(child, 'exit');
  const [data] = await Promise.race([
    once(child.stdout, 'data'),
    exited.then(() => assert.fail('Program exited before reporting its PID.')),
  ]);
  assert.equal(Number(String(data).trim()), child.pid);
  child.kill('SIGINT');
  assert.deepEqual(await exited, [null, 'SIGINT']);
});

test('Linux only reads approved effective agent-key references and never logs returned values', linux, t => {
  const f = fixture(t);
  const calls = path.join(f.folder, 'helper-calls');
  f.put('home/.local/bin/agent-key', `#!/bin/sh
[ "$1" = "--strict" ] || exit 9
printf '%s\\n' "$2" >> "${calls}"
printf '%s' 'fake-only-helper-stderr' >&2
case "$2" in
  env/stub-named) printf '%s' 'fake-only-returned-value' ;;
  *) printf '%s' 'fake-only-failed-value'; exit 7 ;;
esac
`, 0o700);
  fs.appendFileSync(f.common, 'ACM_TEST_SECRET = { agent_key = "env/not-approved" }\n');
  f.put('config/profiles/named.toml', '[launch.env]\nACM_TEST_SECRET = { agent_key = "env/stub-named" }\n');
  f.put('device.toml', 'version = 1\nplatform = "linux"\n[launchAgentKeys]\nACM_TEST_SECRET = "env/stub-named"\n');
  const probe = ['--', process.execPath, '-e',
    'process.exitCode = process.env.ACM_TEST_SECRET === "fake-only-returned-value" ? 23 : 1'];
  let result = f.invoke(probe);
  assert.equal(result.status, 1);
  assert.equal(result.stderr, '');
  assert.equal(fs.existsSync(calls), false);
  result = f.invoke(['--env', 'named', ...probe]);
  assert.equal(result.status, 23, result.stderr);
  assert.equal(result.stdout + result.stderr, '');
  assert.equal(fs.readFileSync(calls, 'utf8'), 'env/stub-named\n');
  f.put('device.toml', 'version = 1\nplatform = "linux"\n[launchAgentKeys]\nACM_TEST_SECRET = "env/not-approved"\n');
  result = f.invoke(probe);
  assert.equal(result.status, 1);
  assert.equal(result.stderr, '');
  assert.doesNotMatch(result.stdout + result.stderr, /fake-only/);
  assert.equal(fs.readFileSync(calls, 'utf8'), 'env/stub-named\nenv/not-approved\n');
});

test('managed Codex, Pi and Claude share the launch env and keep credentials out of read-only checks and probes', linux, t => {
  const f = fixture(t);
  f.put('config/config.toml', 'version = 2\n[launch.env]\nACM_MODE = "common"\nACM_COMMON = "retained"\n' +
    'ACM_TEST_SECRET = { agent_key = "env/unapproved" }\n');
  f.put('config/profiles/named.toml', '[launch.env]\nACM_MODE = "named"\nACM_TEST_SECRET = { agent_key = "env/approved" }\n');
  const calls = path.join(f.folder, 'helper-calls');
  f.put('home/.local/bin/agent-key', `#!/bin/sh
printf '%s\n' "$2" >> "${calls}"
[ "$1" = "--strict" ] && [ "$2" = "env/approved" ] || exit 6
printf 'helper-internal-text' >&2
printf 'fixture-credential-value'
`, 0o700);
  const versions = { codex: 'codex-cli 0.180.0', pi: '1.11.0', claude: '2.1.357 (Claude Code)' };
  const engines = {};
  for (const [engine, version] of Object.entries(versions)) {
    const stub = f.put(`${engine}.mjs`, `
      import { spawnSync } from 'node:child_process';
      const args = process.argv.slice(2);
      if (args[0] === '--version') {
        if (process.env.ACM_TEST_SECRET) process.exit(80);
        console.log(${JSON.stringify(version)});
      } else {
        const expected = process.env.ACM_MODE === 'project' ? 'fixture-dotenv-value' : 'fixture-credential-value';
        const nested = spawnSync(process.execPath, ['-e', 'process.exitCode = +(process.env.ACM_TEST_SECRET !== process.argv[1])', expected]);
        console.log(JSON.stringify({ cwd: process.cwd(), mode: process.env.ACM_MODE, common: process.env.ACM_COMMON,
          keyMatches: process.env.ACM_TEST_SECRET === expected, nested: nested.status, args }));
      }
    `);
    engines[engine] = { executable: process.execPath, nodeEntry: stub };
  }
  const device = { version: 1, platform: 'linux', engines, launchAgentKeys: { ACM_TEST_SECRET: 'env/approved' } };
  f.put('device.toml', encodeToml(device));
  f.env.ACM_TEST_SECRET = 'inherited-fixture-value';
  const run = (...args) => f.invoke(['--env', 'named', '--', ...args]);
  const checks = [['list', '--names'], ['desc', 'named', '--json'], ['check', 'named'],
    ...Object.keys(versions).flatMap(engine => ['preview', 'doctor'].map(command => [command, '--json', '--engine', engine, '--env', 'named']))];
  for (const args of checks) {
    const result = f.invoke(args);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.doesNotMatch(result.stdout + result.stderr, /fixture-credential-value|helper-internal-text|env\/approved/);
    if (args[0] !== 'list') assert.match(result.stdout, /ACM_TEST_SECRET/);
  }
  assert.equal(fs.existsSync(calls), false);
  for (const engine of Object.keys(versions)) {
    const result = run(engine, '--', 'fixture prompt');
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.doesNotMatch(result.stdout + result.stderr, /fixture-credential-value|helper-internal-text/);
    const { args, ...observed } = JSON.parse(result.stdout);
    assert.deepEqual(observed, { cwd: f.cwd, mode: 'named', common: 'retained', keyMatches: true, nested: 0 });
    assert.deepEqual(args.slice(-2), ['--', 'fixture prompt']);
    const partial = f.invoke(['--', engine]);
    assert.equal(partial.status, 0, partial.stderr);
    assert.equal(JSON.parse(partial.stdout).keyMatches, false);
  }
  assert.equal(fs.readFileSync(calls, 'utf8'), 'env/approved\n'.repeat(3));
  f.put('home/.local/bin/agent-key', '#!/bin/sh\nprintf fixture-credential-value\nexit 7\n', 0o700);
  const partial = run('codex');
  assert.equal(partial.status, 0, partial.stderr);
  assert.equal(JSON.parse(partial.stdout).keyMatches, false);
  assert.doesNotMatch(partial.stdout + partial.stderr, /fixture-credential-value/);
  f.put('work with spaces/.env', 'ACM_ENVS=named\nACM_MODE=project\nACM_TEST_SECRET=fixture-dotenv-value\n');
  for (const engine of Object.keys(versions)) {
    const preview = f.invoke(['preview', '--engine', engine, '--json']);
    assert.equal(preview.status, 0, preview.stderr);
    assert.doesNotMatch(preview.stdout, /fixture-dotenv-value/);
    assert.ok(JSON.parse(preview.stdout).launchVariables.some(row => row.name === 'ACM_TEST_SECRET' && row.source === 'dotenv'));
    const result = f.invoke(['--', engine, '--', 'fixture prompt']);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const { args, ...observed } = JSON.parse(result.stdout);
    assert.deepEqual(observed, { cwd: f.cwd, mode: 'project', common: 'retained', keyMatches: true, nested: 0 });
    assert.deepEqual(args.slice(-2), ['--', 'fixture prompt']);
  }
});

test('Win32 runs the installed native executable and both explicitly selected shells', windows, t => {
  const f = fixture(t);
  const programs = [
    [path.join(f.env.SystemRoot, 'System32', 'cmd.exe'), '/d', '/c', 'echo', '%ACM_MODE%'],
    [path.join(f.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      '-NoProfile', '-Command', '[Console]::WriteLine($env:ACM_MODE)'],
  ];
  for (const args of programs) {
    const result = f.invoke(['--env', 'named', '--', ...args]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), 'named');
  }
  f.put('config/profiles/win-path.toml', `[launch.env]\nPath = ${JSON.stringify(path.dirname(process.execPath))}\n`);
  const fromPath = f.invoke(['--env', 'win-path', '--', 'node', '-p', 'process.env.ACM_MODE']);
  assert.equal(fromPath.status, 0, fromPath.stderr);
  assert.equal(fromPath.stdout.trim(), 'common');
  const result = f.invoke(['--', 'some-wrapper.cmd']);
  assert.equal(result.status, 126);
  assert.equal(JSON.parse(result.stderr).error.code, 'PROGRAM_EXEC');
});

function npmAgent(f, root, engine, packageName, bin, content = '') {
  const directory = `${root}/node_modules/${packageName}`;
  f.put(`${directory}/package.json`, JSON.stringify({ name: packageName, bin: { [engine]: bin } }));
  const target = `node_modules/${packageName}/${bin}`.replaceAll('/', '\\');
  f.put(`${root}/${engine}.cmd`, `@echo OFF\r\nif exist "%dp0%\\node.exe" exit /b 99\r\n"%_prog%" "%dp0%\\${target}" %*\r\n`);
  f.put(`${root}/${engine}.ps1`, 'exit 99\n');
  return f.put(`${directory}/${bin}`, content);
}

test('npm bin and shim resolution validates the declared package and target on any host', t => {
  const f = fixture(t);
  const root = path.join(f.folder, 'npm-fixture');
  const oldPi = npmAgent(f, 'npm-fixture', 'pi', '@earendil-works/pi-coding-agent', 'dist/cli.js');
  assert.deepEqual(windowsNpmEntry(root, 'pi').candidate, { file: process.execPath, prefix: [oldPi] });
  const bundled = npmAgent(f, 'npm-fixture', 'pi', '@earendil-works/pi-coding-agent', 'dist/bundle/cli.js');
  assert.deepEqual(windowsNpmEntry(root, 'pi').candidate, { file: process.execPath, prefix: [bundled] });

  f.put('npm-fixture/pi.cmd', '"%~dp0\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\cli.js" %*\r\n');
  assert.match(windowsNpmEntry(root, 'pi').issue, /disagrees/);
  f.put('npm-fixture/pi.cmd', '"%~dp0..\\outside.js" %*\r\n');
  assert.match(windowsNpmEntry(root, 'pi').issue, /disagrees/);
  const pi = 'npm-fixture/node_modules/@earendil-works/pi-coding-agent';
  f.put(`${pi}/package.json`, '{"name":"@earendil-works/pi-coding-agent","bin":{"pi":"../outside.js"}}');
  assert.match(windowsNpmEntry(root, 'pi').issue, /outside/);
  f.put(`${pi}/package.json`, '{"name":"@earendil-works/pi-coding-agent","bin":{"pi":"dist/absent.js"}}');
  f.put('npm-fixture/pi.cmd', '"%~dp0node_modules\\@earendil-works\\pi-coding-agent\\dist\\absent.js" %*\r\n');
  assert.match(windowsNpmEntry(root, 'pi').issue, /missing or unreadable/);

  const claude = npmAgent(f, 'npm-fixture', 'claude', '@anthropic-ai/claude-code', 'bin/claude.exe');
  assert.deepEqual(windowsNpmEntry(root, 'claude').candidate, { file: claude, prefix: [] });
  const claudeNode = npmAgent(f, 'npm-fixture', 'claude', '@anthropic-ai/claude-code', 'cli.js');
  assert.deepEqual(windowsNpmEntry(root, 'claude').candidate, { file: process.execPath, prefix: [claudeNode] });
});

test('Win32 bare ACM names run both generations of installed npm entrypoints', windows, t => {
  const f = fixture(t);
  const baseEnv = { ...f.env };
  delete baseEnv.ACM_CONFIG_DIR;
  delete baseEnv.ACM_DEVICE_FILE;
  const probe = `
    console.log(JSON.stringify({ args: process.argv.slice(2), mode: process.env.ACM_MODE }));
    process.exitCode = 43;
  `;
  const script = f.put('verify launch.cjs', probe);
  const policy = f.put('npm-launch-config/config.toml', 'version = 2\n');
  f.put('npm-launch-config/profiles/named.toml', '[launch.env]\nACM_MODE = "selected"\n');

  for (const [layout, piEntry, claudeEntry] of [
    ['native claude', 'dist/cli.js', 'bin/claude.exe'],
    ['node claude', 'dist/bundle/cli.js', 'cli.js'],
  ]) {
    // Each layout owns its executables. Reuse them across config modes without
    // rewriting a binary that Windows may still have mapped after it exits.
    const root = `${layout}/npm`;
    const env = {
      ...baseEnv, APPDATA: path.join(f.folder, layout),
      PATH: path.join(f.folder, root) + path.delimiter + baseEnv.PATH,
    };
    const codexNative = f.put(`${root}/node_modules/@openai/codex/node_modules/@openai/` +
      'codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe', '');
    fs.copyFileSync(process.execPath, codexNative);
    npmAgent(f, root, 'codex', '@openai/codex', 'bin/codex.js', `
      const { spawnSync } = require('node:child_process');
      const result = spawnSync(${JSON.stringify(codexNative)}, [${JSON.stringify(script)}, ...process.argv.slice(2)],
        { stdio: 'inherit' });
      process.exitCode = result.status ?? 2;
    `);
    npmAgent(f, root, 'pi', '@earendil-works/pi-coding-agent', piEntry, probe);
    const claude = npmAgent(f, root, 'claude', '@anthropic-ai/claude-code', claudeEntry, probe);
    if (claudeEntry.endsWith('.exe')) fs.copyFileSync(process.execPath, claude);
    for (const withConfig of [false, true]) {
      const launchEnv = withConfig ? { ...env, ACM_CONFIG_DIR: path.dirname(policy) } : env;
      for (const engine of ['codex', 'pi', 'claude']) {
        const flags = withConfig ? ['--env', 'named'] : [];
        const args = engine === 'claude' && claudeEntry.endsWith('.exe') ? [script, ...argvFixture] : argvFixture;
        const result = f.invoke([...flags, '--', engine, ...args], { env: launchEnv });
        assert.equal(result.status, 43, `${engine} ${piEntry} ${claudeEntry}: ${result.stderr}`);
        assert.deepEqual(JSON.parse(result.stdout), { args: argvFixture, mode: withConfig ? 'selected' : 'parent' });
      }
    }
    f.put(`${root}/pi.cmd`, '"%~dp0..\\outside.js" %*\r\n');
    // Keep the negative case from finding a real npm installation after this shim.
    const missing = f.invoke(['--', 'pi'], { env: { ...env, PATH: path.join(f.folder, root) } });
    assert.equal(missing.status, 2, 'The malformed Pi shim should leave no eligible executable.');
    assert.equal(JSON.parse(missing.stderr).error.code, 'ENGINE_MISSING');
    assert.match(missing.stderr, /shim target disagrees/);
  }
});
