import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const linux = { skip: process.platform !== 'linux' };

test('prebuilt install switches and rolls back without touching a running release or another CLI', { ...linux, timeout: 10000 }, async t => {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'acm-prebuilt-test-')));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const write = (file, contents, mode = 0o600) => {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, contents, { mode });
  };
  const home = path.join(temp, 'user with spaces');
  const other = path.join(home, '.local/bin/acm');
  write(other, 'existing CLI', 0o700);
  const otherStamp = fs.statSync(other);
  const env = { HOME: home, PATH: path.dirname(process.execPath) + path.delimiter + '/usr/bin:/bin' };
  const entry = path.join(home, '.local/share/acm-program/bin/acm');
  const old = 'a'.repeat(40);
  const next = 'b'.repeat(40);
  const third = 'c'.repeat(40);
  const makePackage = revision => {
    const root = path.join(temp, revision);
    const files = {
      'package.json': '{"type":"module"}',
      'core/host.mjs': "export const pythonCommand = () => '/usr/bin/python3';",
      'bin/acm.mjs': `console.log('${revision}'); if (process.argv.includes('wait')) {
        process.stdin.resume();
        process.stdin.on('end', () => { process.exitCode = 43; });
      }`,
    };
    const hashes = {};
    for (const [name, content] of Object.entries(files)) {
      write(path.join(root, 'program', name), content);
      hashes[name] = createHash('sha256').update(content).digest('hex');
    }
    write(path.join(root, 'program/release.json'), JSON.stringify({ revision, platform: 'linux', arches: ['x64'], files: hashes }));
    for (const name of ['install.mjs', 'acm']) {
      const bytes = fs.readFileSync(new URL('../packaging/prebuilt/' + name, import.meta.url));
      write(path.join(root, name), bytes);
    }
    return root;
  };
  const install = (root, ...args) => spawnSync(process.execPath, [path.join(root, 'install.mjs'), ...args], { env, encoding: 'utf8' });
  const report = (root, ...args) => {
    const result = install(root, ...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const first = makePackage(old), second = makePackage(next);
  assert.equal(report(first, 'status').active, null);
  assert.equal(report(first).previous, null);
  const running = spawn(entry, ['wait'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => { if (running.exitCode === null && running.signalCode === null) running.kill(); });
  const closed = once(running, 'exit');
  const [output] = await once(running.stdout, 'data');
  assert.equal(output.toString().trim(), old);
  assert.equal(report(second).previous, old);
  assert.equal(spawnSync(entry, { env, encoding: 'utf8' }).stdout.trim(), next);
  assert.equal(running.exitCode, null);
  running.stdin.end();
  assert.deepEqual(await closed, [43, null]);
  assert.equal(report(second, 'rollback', old).active, old);
  assert.equal(spawnSync(entry, { env, encoding: 'utf8' }).stdout.trim(), old);
  const conflicting = makePackage(third);
  fs.appendFileSync(path.join(conflicting, 'acm'), '# Different launcher\n');
  assert.match(install(conflicting).stderr, /Existing launcher differs/);
  assert.deepEqual(report(second, 'status').releases, [old, next]);
  assert.equal(report(second, 'deactivate').previous, old);
  assert.equal(spawnSync(entry, { env }).status, 2);
  assert.equal(fs.statSync(other).ino, otherStamp.ino);
  assert.equal(fs.readFileSync(other, 'utf8'), 'existing CLI');
});
