import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = process.env.ACM_HELP_TEST_ENTRY ?? fileURLToPath(new URL('../bin/acm.mjs', import.meta.url));

test('public help and read-only JSON modes work through the CLI with a zero-config home', t => {
  const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'acm-help-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = {
    HOME: home, USERPROFILE: home, LOCALAPPDATA: home, XDG_CONFIG_HOME: path.join(home, 'config'),
    PATH: path.dirname(process.execPath) + path.delimiter + (process.platform === 'win32' ? process.env.PATH : '/usr/bin:/bin'),
    ...(process.platform === 'win32' && { SystemRoot: process.env.SystemRoot }),
  };
  const invoke = (...args) => process.env.ACM_HELP_TEST_ENTRY
    ? spawnSync(cli, args, { env, encoding: 'utf8' })
    : spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8' });
  const readJson = (args, status = 0) => {
    const result = invoke(...args);
    assert.equal(result.status, status, result.stderr || result.stdout);
    assert.equal(result.stderr, '');
    return JSON.parse(result.stdout);
  };
  const error = (args, code, status = 2) => {
    const result = invoke(...args);
    assert.equal(result.status, status, result.stderr);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr.trim().split('\n').length, 1);
    assert.equal(JSON.parse(result.stderr).error.code, code);
  };
  const root = readJson(['--help', '--json']);
  assert.equal(root.schemaVersion, 1);
  assert.equal(root.name, 'acm');
  assert.match(invoke('--help').stdout, /Agent Capability Manager/);
  assert.deepEqual(readJson(['--json', '-h']), root);
  for (const flag of ['--porcelain', '--porcelain=v1', '--porcelain=1']) {
    assert.deepEqual(readJson(['--help', flag]), root);
    assert.deepEqual(readJson(['list', flag]), { profiles: [], envs: [] });
  }
  const names = ['help', 'list', 'desc', 'check', 'preview', 'registry', 'resolve', 'doctor', 'diff', 'asset-path',
    'apply', 'remove', 'export', 'import', 'undo-import', 'install', 'update', 'link-skill', 'rollback', 'run'];
  assert.deepEqual(root.commands.map(({ name }) => name).sort(), names.sort());
  for (const { name, summary } of root.commands) {
    const page = readJson([name, '--help', '--json']);
    assert.equal(page.name, name);
    assert.equal(page.summary, summary);
    assert.equal(typeof page.readOnly, 'boolean');
    assert.ok(page.usage.length && page.parameters.length && page.examples.length);
    const human = invoke(name, '--help');
    assert.equal(human.status, 0, human.stderr);
    assert.ok(human.stdout.includes(summary));
    for (const example of page.examples) assert.ok(human.stdout.includes(example));
    assert.deepEqual(readJson(['help', name, '--json']), page);
  }
  assert.equal(readJson(['describe', '--help', '--json']).name, 'desc');
  const previewHelp = readJson(['preview', '--help', '--json']);
  assert.deepEqual(root.planned, []);
  assert.deepEqual(previewHelp.planned, root.planned);
  assert.deepEqual(previewHelp.features, root.features);
  const [dotenv] = root.features;
  assert.equal(dotenv.status, 'supported');
  assert.equal(dotenv.task, '251');
  assert.deepEqual(dotenv.selectionPrecedence, ['cli', 'dotenv', 'process']);
  assert.deepEqual(dotenv.outputFields.map(({ name }) => name), ['selection.envs', 'selection.dotenvPath', 'selection.conflicts', 'launchVariables']);
  assert.deepEqual(previewHelp.outputFields, [
    { name: 'context.env', aliases: [{ name: 'context.acmProfile', deprecated: true }] }, ...dotenv.outputFields,
  ]);
  assert.ok(dotenv.parameters[0].repeatable);
  assert.equal(dotenv.exitCodes[0].code, 2);
  assert.equal(root.parameters.find(({ name }) => name === '--env').repeatable, true);
  assert.deepEqual(root.parameters.find(({ name }) => name === '--env').aliases, [
    { name: '--acm-profile', deprecated: true }, { name: '--profile', deprecated: true },
  ]);
  assert.deepEqual(root.exitCodes.map(({ code }) => code), [0, 2, 2, 2, 126, 127, null]);
  assert.deepEqual(readJson(['list', '--json']), { profiles: [], envs: [] });
  assert.equal(readJson(['preview', '--json']).executionAllowed, false);
  for (const engine of ['codex', 'pi', 'claude']) {
    assert.deepEqual(readJson(['preview', '--engine', engine, '--json']), readJson(['preview', '--engine', engine]));
  }
  assert.equal(readJson(['resolve', '--simulate', '--json']).simulation, true);
  assert.deepEqual(readJson(['registry', '--json']).envs, []);
  assert.equal(readJson(['remove', 'unknown', '--dry-run', '--json']).status, 'unchanged');
  error(['preview', '--incorrect', '--json'], 'USAGE');
  error(['preview', '--porcelain=v2'], 'USAGE');
  error(['preview', '--json', '--porcelain=v1'], 'USAGE');
  error(['help', 'missing', '--json'], 'USAGE');
  error(['preview', '--env', 'missing', '--json'], 'ACM_PROFILE_SOURCE');
  error(['preview', '--env', 'missing,second', '--json'], 'ACM_PROFILE_SOURCE');
  error(['preview', '--env', 'missing', '--env', 'second', '--json'], 'ACM_PROFILE_SOURCE');
  error(['desc', 'missing', '--json'], 'PORTABLE_CONFIG');
  error(['check', 'missing', '--json'], 'PORTABLE_CONFIG');
  error(['asset-path', '--kind', 'personal', '--id', 'example', '--json', '--device', path.join(home, 'missing.toml')], 'CONFIG_TOML');
  error(['--', 'acm-missing-program'], 'PROGRAM_NOT_FOUND', 127);
  assert.deepEqual(readJson(['--', process.execPath, '-e',
    'console.log(JSON.stringify(process.argv.slice(1))); process.exitCode = 31', '--', '--help', '--json', '--porcelain=v2'], 31),
  ['--help', '--json', '--porcelain=v2']);
  assert.deepEqual(fs.readdirSync(home), []);

  const profiles = path.join(home, '.agents/acm/profiles');
  fs.mkdirSync(profiles, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(profiles, 'example.toml'), '[skills]\nvisible = ["missing-skill"]\n', { mode: 0o600 });
  const checked = readJson(['check', 'example', '--json'], 2);
  assert.equal(checked.status, 'incomplete');
  assert.deepEqual(checked.missing.map(({ name }) => name), ['missing-skill']);
  const selected = readJson(['preview', '--env', 'example', '--json']);
  assert.equal(selected.context.env, 'example');
  assert.deepEqual(readJson(['preview', '--acm-profile', 'example', '--json']), selected);
  assert.equal(readJson(['desc', 'example', '--json']).name, 'example');
});
