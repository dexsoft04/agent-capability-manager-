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
  const protectedFiles = new Map([
    [path.join(home, '.agents/acm/config.toml'), 'version = 2\n'],
    [path.join(home, '.agents/acm/profiles/example.toml'), '[launch.env]\nFOO = "fixture"\n'],
    [path.join(home, 'reference/07_AI-Assets/acm/config.toml'), 'version = 2\n'],
    [path.join(home, 'downloads/import.zip'), Buffer.from([0x50, 0x4b, 0x05, 0x06, ...Array(18).fill(0)])],
    [path.join(home, '.codex/config.toml'), 'model = "fixture"\n'],
  ]);
  for (const [file, content] of protectedFiles) write(file, content);
  const otherStamp = fs.statSync(other);
  const env = { HOME: home, PATH: path.dirname(process.execPath) + path.delimiter + '/usr/bin:/bin' };
  const program = path.join(home, '.local/share/acm-program');
  const entry = path.join(program, 'bin/acm');
  const pointer = path.join(program, 'current');
  const old = 'a'.repeat(40);
  const next = 'b'.repeat(40);
  const third = 'c'.repeat(40);
  const version = '0.1.0';
  const buildDate = '2026-12-25';
  const makePackage = revision => {
    const root = path.join(temp, revision);
    const files = {
      'package.json': JSON.stringify({ type: 'module', version }),
      'core/host.mjs': "export const pythonCommand = () => '/usr/bin/python3';",
      'core/cli-help.mjs': fs.readFileSync(new URL('../core/cli-help.mjs', import.meta.url)),
      'core/launch-output.mjs': fs.readFileSync(new URL('../core/launch-output.mjs', import.meta.url)),
      'core/assembly-size.mjs': fs.readFileSync(new URL('../core/assembly-size.mjs', import.meta.url)),
      'core/skill-summary.mjs': fs.readFileSync(new URL('../core/skill-summary.mjs', import.meta.url)),
      'bin/acm.mjs': `import { acmVersionLabel, readAcmVersion } from '../core/launch-output.mjs';
      console.log(process.argv.includes('--version') ? acmVersionLabel(readAcmVersion()) : '${revision}');
      if (process.argv.includes('wait')) {
        process.stdin.resume();
        process.stdin.on('end', () => { process.exitCode = 43; });
      }`,
    };
    const hashes = {};
    for (const [name, content] of Object.entries(files)) {
      write(path.join(root, 'program', name), content);
      hashes[name] = createHash('sha256').update(content).digest('hex');
    }
    write(path.join(root, 'program/release.json'),
      JSON.stringify({ revision, version, buildDate, platform: 'linux', arches: ['x64'], files: hashes }));
    for (const name of ['install.sh', 'install.mjs', 'acm']) {
      const bytes = fs.readFileSync(new URL('../packaging/prebuilt/' + name, import.meta.url));
      write(path.join(root, name), bytes, 0o700);
    }
    return root;
  };
  const install = (root, ...args) => spawnSync(path.join(root, 'install.sh'), args, { env, encoding: 'utf8' });
  const report = (root, ...args) => {
    const result = install(root, ...args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    return JSON.parse(result.stdout);
  };
  const first = makePackage(old), second = makePackage(next);
  const help = report(first, '--help', '--json');
  assert.equal(help.schemaVersion, 1);
  assert.equal(help.name, 'install.sh');
  assert.deepEqual(report(first, '--help', '--porcelain=v1'), help);
  assert.deepEqual(report(first, 'status', '--porcelain=v1'), report(first, 'status', '--json'));
  const formatError = install(first, 'status', '--porcelain=v2');
  assert.equal(formatError.status, 2);
  assert.equal(formatError.stdout, '');
  assert.equal(JSON.parse(formatError.stderr).error.code, 'USAGE');
  assert.match(install(first, '--help').stdout, /Usage/);
  for (const { name } of help.commands) {
    const page = report(first, name, '--help', '--json');
    assert.equal(page.name, name);
    assert.match(install(first, name, '--help').stdout, new RegExp(`install.sh ${name}`));
  }
  const usageError = install(first, 'rollback', 'bad-revision');
  assert.equal(usageError.status, 2);
  assert.equal(usageError.stdout, '');
  assert.equal(JSON.parse(usageError.stderr).error.code, 'USAGE');
  assert.equal(install(first, 'update').status, 2);
  assert.deepEqual(report(first, 'status', '--json').writtenPaths, []);
  assert.equal(report(first, 'status').active, null);
  const installed = report(first);
  assert.equal(installed.previous, null);
  assert.equal(installed.version, version);
  assert.equal(spawnSync(entry, ['--version'], { env, encoding: 'utf8' }).stdout.trim(), `acm(${version} ${buildDate})`);
  assert.deepEqual(installed.writtenPaths.filter(file => file === program || file.startsWith(program + path.sep)).sort(),
    [program, ...fs.readdirSync(program, { recursive: true }).map(file => path.join(program, file))].sort());
  assert.deepEqual(report(first, 'install').writtenPaths, []);
  const running = spawn(entry, ['wait'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => { if (running.exitCode === null && running.signalCode === null) running.kill(); });
  const closed = once(running, 'exit');
  const [output] = await once(running.stdout, 'data');
  assert.equal(output.toString().trim(), old);
  const updated = report(second, 'update');
  assert.equal(updated.previous, old);
  assert.ok(updated.writtenPaths.includes(pointer));
  assert.ok(updated.writtenPaths.includes(path.join(program, 'releases', next, 'release.json')));
  assert.equal(spawnSync(entry, { env, encoding: 'utf8' }).stdout.trim(), next);
  assert.equal(running.exitCode, null);
  const rolledBack = report(second, 'rollback', old);
  assert.equal(rolledBack.active, old);
  assert.deepEqual(rolledBack.writtenPaths, [pointer]);
  assert.equal(running.exitCode, null);
  running.stdin.end();
  assert.deepEqual(await closed, [43, null]);
  assert.equal(spawnSync(entry, { env, encoding: 'utf8' }).stdout.trim(), old);
  const conflicting = makePackage(third);
  fs.appendFileSync(path.join(conflicting, 'acm'), '# Different launcher\n');
  assert.match(install(conflicting).stderr, /Existing launcher differs/);
  assert.deepEqual(report(second, 'status').releases, [old, next]);
  const deactivated = report(second, 'deactivate');
  assert.equal(deactivated.previous, old);
  assert.deepEqual(deactivated.removedPaths, [pointer]);
  assert.equal(spawnSync(entry, { env }).status, 2);
  assert.equal(report(second, 'rollback', old).active, old);
  const foreign = path.join(program, 'unowned.txt');
  write(foreign, 'preserve');
  const blocked = install(second, 'uninstall');
  assert.equal(blocked.status, 2);
  assert.equal(blocked.stdout, '');
  assert.equal(JSON.parse(blocked.stderr).error.code, 'INSTALL_BLOCKED');
  assert.equal(fs.readFileSync(foreign, 'utf8'), 'preserve');
  fs.unlinkSync(foreign);
  const allInstalledPaths = [program, ...fs.readdirSync(program, { recursive: true }).map(file => path.join(program, file))].sort();
  const cleaned = report(second, 'uninstall');
  assert.deepEqual(cleaned.removedPaths.sort(), allInstalledPaths);
  assert.ok(cleaned.removedPaths.every(file => !fs.existsSync(file)));
  assert.equal(fs.existsSync(entry), false);
  assert.deepEqual(report(second, 'clean').removedPaths, []);
  for (const [file, content] of protectedFiles) assert.deepEqual(fs.readFileSync(file), Buffer.from(content));
  assert.equal(fs.statSync(other).ino, otherStamp.ino);
  assert.equal(fs.readFileSync(other, 'utf8'), 'existing CLI');
});
