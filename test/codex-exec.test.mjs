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
