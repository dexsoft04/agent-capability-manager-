import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { launchCodexSessionSkills } from '../core/codex-session-skills.mjs';

test('private Codex exec follows the native ancestor check and leaves caller remotes alone', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-codex-exec-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  t.mock.method(os, 'tmpdir', () => root);
  const stderr = t.mock.method(process.stderr, 'write', () => true);
  const spec = { file: process.execPath, prefix: [] };
  const file = path.join(root, 'SKILL.md');
  fs.writeFileSync(file, 'Fixture Skill.');
  const native = { args: [], skillAdditions: [{ id: 'fixture', file, mode: 'visible' }] };
  const repo = path.join(root, 'repo');
  const child = path.join(repo, 'child');
  const linked = path.join(root, 'linked');
  const empty = path.join(root, 'not-a-repo');
  const plain = path.join(root, 'plain');
  for (const dir of [child, linked, plain, path.join(repo, '.git'), path.join(empty, '.git')]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(path.join(repo, '.git/HEAD'), '');
  fs.writeFileSync(path.join(linked, '.git'), 'The native exec check only looks up this file.');
  const processExit = t.mock.fn((_spec, _args, _options, beforeLaunch) => { beforeLaunch(); return 22; });
  const verify = t.mock.fn(() => {
    assert.ok(fs.readdirSync(root).some(name => name.startsWith('acm-cdx-')));
    throw new Error('Stop before launching the test server');
  });
  const execute = (cwd, argv, check = verify) =>
    launchCodexSessionSkills(spec, native, argv, argv, { cwd }, processExit, () => {}, check);

  for (const [cwd, argv] of [
    [plain, ['exec', '--', 'fixture']],
    [empty, ['e', 'fixture']],
    [plain, ['exec', '--', '--skip-git-repo-check']],
    [plain, ['exec', '-o', 'exec', '--', 'fixture']],
    [repo, ['exec', '-C', '../plain', 'fixture']],
    [repo, ['--cd=../plain', 'exec', 'fixture']],
  ]) {
    assert.equal(await execute(cwd, argv), 1);
  }
  assert.equal(processExit.mock.callCount(), 0);
  assert.equal(verify.mock.callCount(), 0);
  assert.equal(stderr.mock.callCount(), 6);
  assert.ok(stderr.mock.calls.every(call => call.arguments[0] ===
    'Not inside a trusted directory and --skip-git-repo-check was not specified.\n'));

  for (const [cwd, argv] of [
    [repo, ['exec', 'fixture']],
    [child, ['e', 'fixture']],
    [linked, ['exec', 'fixture']],
    [plain, ['exec', '--skip-git-repo-check', 'fixture']],
    [plain, ['exec', '-C=../repo', 'fixture']],
    [repo, ['exec', '--', '--remote']],
  ]) {
    await assert.rejects(execute(cwd, argv), /Stop before launching the test server/);
  }
  assert.equal(stderr.mock.callCount(), 6);
  assert.equal(verify.mock.callCount(), 6);

  for (const argv of [
    ['exec', '--remote', 'unix:///fixture.sock', 'fixture'],
    ['--remote=unix:///fixture.sock', 'exec', '--web-search=disabled', 'fixture'],
    ['exec', '--help'],
  ]) {
    assert.equal(await execute(plain, argv, () => {}), 22);
    assert.deepEqual(processExit.mock.calls.at(-1).arguments[1], argv);
  }
  assert.equal(stderr.mock.callCount(), 6);
  assert.ok(!fs.readdirSync(root).some(name => name.startsWith('acm-cdx-')));
});

test('private Codex exec only sends a single fresh disabled search option to the verified server', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-codex-search-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  t.mock.method(os, 'tmpdir', () => root);
  fs.mkdirSync(path.join(root, '.git'));
  fs.writeFileSync(path.join(root, '.git', 'HEAD'), '');
  const skill = path.join(root, 'SKILL.md');
  const entry = path.join(root, 'entry.mjs');
  const recorded = path.join(root, 'server.json');
  fs.writeFileSync(skill, 'Fixture Skill.');
  fs.writeFileSync(entry, `
    import fs from 'node:fs';
    const [version, ...args] = process.argv.slice(2);
    if (args[0] === '--version') console.log('codex-cli ' + version);
    else fs.writeFileSync(${JSON.stringify(recorded)}, JSON.stringify(args));
  `);
  const native = { args: ['-c', 'developer_instructions="Keep this setting"'],
    skillAdditions: [{ id: 'fixture', file: skill, mode: 'visible' }] };
  const processExit = t.mock.fn((_spec, _args, _options, beforeLaunch) => { beforeLaunch(); return 22; });
  const options = { cwd: root, env: process.env };
  const launch = (argv, version = '0.180.0') =>
    launchCodexSessionSkills({ file: process.execPath, prefix: [entry, version] }, native,
      [...native.args, ...argv], argv, options, processExit, () => {});
  const serverArgs = async (argv, version) => {
    fs.rmSync(recorded, { force: true });
    await assert.rejects(launch(argv, version), /did not start its private skill socket/);
    return JSON.parse(fs.readFileSync(recorded, 'utf8')).slice(0, -2);
  };
  const base = [...native.args, 'app-server'];
  const disabled = [...native.args, '-c', 'web_search="disabled"', 'app-server'];

  for (const argv of [
    ['exec', '--web-search', 'disabled', 'prompt'],
    ['e', 'prompt', '--web-search=disabled'],
    ['exec', '--web-search=disabled', '--', 'resume'],
    ['-cmodel=gpt-5', 'exec', '--output-last-message=--web-search=live', '--web-search=disabled'],
  ]) assert.deepEqual(await serverArgs(argv), disabled);

  for (const argv of [
    ['--web-search=disabled', 'exec', 'prompt'],
    ['exec', '--', '--web-search=disabled'],
    ['exec', '-o', '--', '--web-search=disabled'],
    ['exec', '--web-search=disabled', '--web-search=disabled'],
    ['exec', '--web-search=disabled', '--web-search=live'],
    ['exec', '--web-search=disabled', '-c=web_search=live'],
    ['--config', 'web_search=disabled', 'exec', '--web-search=disabled'],
    ['exec', '--web-search=disabled', 'resume', 'fixture'],
    ['exec', 'fork', '--web-search=disabled', 'fixture'],
    ['exec', '--web-search=live'],
  ]) assert.deepEqual(await serverArgs(argv), base);
  assert.deepEqual(await serverArgs(['exec', '--web-search=disabled'], '0.179.0'), base);

  const remote = ['exec', '--remote=unix:///fixture.sock', '--web-search=disabled', 'prompt'];
  assert.equal(await launch(remote), 22);
  assert.deepEqual(processExit.mock.calls.at(-1).arguments[1], [...native.args, ...remote]);
});
