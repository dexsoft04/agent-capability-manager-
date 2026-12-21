import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/acm.mjs', import.meta.url));
const supported = { skip: !['linux', 'darwin'].includes(process.platform) };
const skill = (name, note = 'A public Skill.') => `---\nname: ${name}\ndescription: >-\n  ${note}\n  Continued.\n---\nFixture body.\n`;
const profile = name => `description = "Profile ${name}."\n[skills]\nexplicit = ["shared"]\ndisabled = ["ignored"]\n`;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'acm-portable-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (file, content) => {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, content, { mode: 0o600 });
    return file;
  };
  function device(name) {
    const home = path.join(root, name);
    const control = path.join(home, '.agents/acm');
    const skills = path.join(home, '.agents/skills');
    const native = path.join(home, '.codex/config.toml');
    const auth = path.join(home, '.codex/auth.json');
    const config = path.join(control, 'config.toml');
    put(native, 'NATIVE_CONFIG_SENTINEL\n');
    put(auth, 'PRIVATE_AUTH_SENTINEL\n');
    put(path.join(home, '.config/acm/device.toml'), 'DEVICE_GATE_SENTINEL\n');
    const invoke = (...args) => spawnSync(process.execPath, [cli, ...args], {
      env: { HOME: home, PATH: '/usr/bin:/bin', CODEX_HOME: path.dirname(native) },
      cwd: root, encoding: 'utf8', timeout: 20000,
    });
    const text = (...args) => {
      const got = invoke(...args);
      assert.equal(got.status, 0, got.stderr || got.stdout);
      return got.stdout;
    };
    const run = (...args) => JSON.parse(text(...args));
    const incomplete = (...args) => {
      const got = invoke(...args);
      assert.equal(got.status, 2, got.stderr || got.stdout);
      const report = JSON.parse(got.stdout);
      assert.equal(report.status, 'incomplete');
      return report.missing;
    };
    const nativeUnchanged = () => {
      assert.equal(fs.readFileSync(native, 'utf8'), 'NATIVE_CONFIG_SENTINEL\n');
      assert.equal(fs.readFileSync(auth, 'utf8'), 'PRIVATE_AUTH_SENTINEL\n');
      assert.equal(fs.readFileSync(path.join(home, '.config/acm/device.toml'), 'utf8'), 'DEVICE_GATE_SENTINEL\n');
    };
    return { home, control, skills, config, run, text, invoke, incomplete, nativeUnchanged };
  }
  const source = path.join(root, 'source');
  const assets = path.join(source, 'skills');
  const alpha = put(path.join(source, 'alpha.toml'), profile('alpha'));
  const beta = put(path.join(source, 'beta.toml'), profile('beta'));
  put(path.join(assets, 'shared/SKILL.md'), skill('shared') + '\n[Reference](references/sample.md)\n');
  put(path.join(assets, 'shared/references/sample.md'), 'Skill reference.');
  const script = put(path.join(assets, 'shared/scripts/tool.sh'), '#!/bin/sh\nexit 0\n');
  fs.chmodSync(script, 0o700);
  const archive = path.join(root, 'transfer.zip');
  return { root, put, device, alpha, beta, assets, archive };
}

function exportSample(f) {
  const a = f.device('source-device');
  a.run('apply', '--source', f.alpha, '--assets', f.assets);
  a.run('apply', '--source', f.beta);
  const result = a.run('export', '--output', f.archive);
  assert.deepEqual(result, { status: 'exported', profiles: ['alpha', 'beta'], skills: ['shared'], files: 6 });
  return a;
}

test('apply requires a named TOML, reuses a standard Skill and removes only the local Profile', supported, t => {
  const f = fixture(t), d = f.device('device');
  assert.equal(d.text('list', '--names'), '');
  assert.deepEqual(d.incomplete('apply', '--source', f.alpha), [{ kind: 'skills', name: 'shared', reason: 'missing' }]);
  assert.equal(fs.existsSync(d.control), false);
  assert.equal(d.run('apply', '--source', f.alpha, '--assets', f.assets).status, 'applied');
  const original = fs.statSync(path.join(d.skills, 'shared/SKILL.md'));
  assert.deepEqual(d.run('apply', '--source', f.beta).reused, ['shared']);
  assert.equal(fs.statSync(path.join(d.skills, 'shared/SKILL.md')).ino, original.ino);
  assert.equal(d.run('check', 'alpha').status, 'ready');
  assert.equal(d.text('list', '--names'), 'alpha\nbeta\n');
  assert.match(d.text('list'), /alpha +Profile alpha/);
  assert.match(d.text('desc', 'alpha'), /shared +profile +explicit +0/);
  assert.equal(d.run('remove', 'alpha').status, 'removed');
  assert.ok(fs.existsSync(f.alpha) && fs.existsSync(path.join(d.skills, 'shared/SKILL.md')));
  assert.equal(d.text('list', '--names'), 'beta\n');
  const reference = path.join(d.skills, 'shared/references/sample.md');
  fs.renameSync(reference, reference + '.saved');
  assert.deepEqual(d.incomplete('check', 'beta'), [{ kind: 'skills', name: 'shared', reason: 'skill-dependency',
    detail: 'Skill shared requires references/sample.md.' }]);
  fs.renameSync(reference + '.saved', reference);
  fs.renameSync(path.join(d.skills, 'shared'), path.join(d.skills, 'parked'));
  assert.deepEqual(d.incomplete('check', 'beta'), [{ kind: 'skills', name: 'shared', reason: 'missing' }]);
  assert.equal(d.text('list', '--names'), 'beta\n');
  assert.deepEqual(d.incomplete('export', '--output', f.archive).map(x => x.profile), ['beta']);
  assert.equal(fs.existsSync(f.archive), false);
  d.nativeUnchanged();
});

test('full transfer to a clean device deduplicates Skill packages and supports re-entrant undo', supported, t => {
  const f = fixture(t), source = exportSample(f), b = f.device('receiver');
  const real = path.join(b.home, 'shared-agents-directory');
  fs.mkdirSync(real, { mode: 0o700 });
  fs.symlinkSync(real, path.join(b.home, '.agents'));
  const first = b.run('import', '--source', f.archive);
  assert.equal(first.status, 'imported');
  assert.equal(first.results.filter(x => x.action === 'added').length, 4);
  assert.equal(b.text('list', '--names'), 'alpha\nbeta\n');
  assert.equal(b.run('check', 'alpha').status, 'ready');
  assert.equal(b.run('check', 'beta').status, 'ready');
  assert.equal(fs.statSync(path.join(b.skills, 'shared/scripts/tool.sh')).mode & 0o777, 0o700);
  assert.equal(fs.readFileSync(path.join(b.skills, 'shared/references/sample.md'), 'utf8'), 'Skill reference.');
  const repeat = b.run('import', '--source', f.archive);
  assert.ok(repeat.results.every(x => x.action === 'reused'));
  assert.deepEqual(b.run('undo-import', repeat.id).results, []);
  const undo = b.run('undo-import', first.id);
  assert.equal(undo.results.every(x => x.status === 'removed'), true);
  assert.deepEqual(b.run('undo-import', first.id), undo);
  assert.equal(b.text('list', '--names'), '');
  assert.equal(fs.existsSync(path.join(b.skills, 'shared')), false);
  assert.equal(fs.existsSync(path.join(b.home, '.local/share/acm/device-assets')), false);
  assert.equal(fs.readdirSync(path.join(b.home, '.local/state/acm/imports')).length, 2);
  source.nativeUnchanged();
  b.nativeUnchanged();
});

test('skip and force report conflicts and preserve originals, later edits and shared consumers', supported, t => {
  const f = fixture(t);
  exportSample(f);
  const b = f.device('receiver');
  const installed = f.put(path.join(b.skills, 'shared/SKILL.md'), skill('shared', 'Original local definition.'));
  fs.chmodSync(installed, 0o640);
  fs.chmodSync(path.dirname(installed), 0o750);
  const standard = b.run('import', '--source', f.archive);
  assert.equal(standard.results.find(row => row.kind === 'skill').reason, 'conflict');
  assert.deepEqual(standard.incomplete.map(row => row.name), ['alpha', 'beta']);
  assert.equal(b.text('list', '--names'), '');
  const forced = b.run('import', '--source', f.archive, '-f');
  assert.equal(forced.results.find(row => row.kind === 'skill').action, 'overwritten');
  assert.deepEqual(forced.sharedImpact[0].profiles, ['alpha', 'beta']);
  assert.match(fs.readFileSync(installed, 'utf8'), /public Skill/);
  assert.equal(b.run('undo-import', forced.id).results.find(row => row.kind === 'skill').status, 'restored');
  assert.match(fs.readFileSync(installed, 'utf8'), /Original local definition/);
  assert.equal(fs.statSync(installed).mode & 0o777, 0o640);
  assert.equal(fs.statSync(path.dirname(installed)).mode & 0o777, 0o750);

  const again = b.run('import', '--source', f.archive, '-f');
  const extra = f.put(path.join(f.root, 'later.toml'), profile('later'));
  b.run('apply', '--source', extra);
  assert.equal(b.run('undo-import', again.id).results.find(row => row.kind === 'skill').status, 'shared-kept');
  b.run('remove', 'later');
  fs.appendFileSync(installed, 'User edit.\n');
  assert.equal(b.run('undo-import', again.id).results.find(row => row.kind === 'skill').status, 'changed-kept');
  assert.match(fs.readFileSync(installed, 'utf8'), /User edit/);
  b.nativeUnchanged();
});

test('ordinary import keeps a conflicting profile and installs independent ones', supported, t => {
  const f = fixture(t);
  exportSample(f);
  const b = f.device('receiver');
  const original = f.put(path.join(b.control, 'profiles/alpha.toml'), 'description = "Local alpha."\n');
  const ordinary = b.run('import', '--source', f.archive);
  assert.equal(ordinary.results.find(row => row.kind === 'profile' && row.name === 'alpha').action, 'skipped');
  assert.equal(ordinary.results.find(row => row.kind === 'profile' && row.name === 'beta').action, 'added');
  const forced = b.run('import', '--source', f.archive, '-f');
  assert.equal(forced.results.find(row => row.kind === 'profile' && row.name === 'alpha').action, 'overwritten');
  assert.match(fs.readFileSync(original, 'utf8'), /Profile alpha/);
  assert.deepEqual(b.run('undo-import', forced.id).results, [{ kind: 'profile', name: 'alpha', status: 'restored' }]);
  assert.match(fs.readFileSync(original, 'utf8'), /Local alpha/);
  assert.equal(b.run('check', 'beta').status, 'ready');
  b.nativeUnchanged();
});

test('scope display and prerequisites distinguish sources, explicit and disabled records', supported, t => {
  const f = fixture(t), d = f.device('receiver');
  const source = path.join(f.root, 'browse');
  f.put(path.join(source, 'acm/config.toml'), 'version = 2\n[skills]\nvisible=["other"]\n');
  f.put(path.join(source, 'acm/profiles/alpha.toml'), profile('alpha'));
  f.put(path.join(source, 'skills/third-party/shared/SKILL.md'), skill('shared', 'Third-party public description.'));
  f.put(path.join(source, 'skills/personal/other/SKILL.md'), skill('other'));
  assert.equal(d.text('list', '--source', source, '--names'), 'alpha\n');
  const third = d.text('desc', 'alpha', '--source', source, '--origin', 'third-party');
  assert.match(third, /shared +profile +explicit +0 +third-party +\d{4}-\d\d-\d\d/);
  assert.doesNotMatch(third, /other|Fixture body/);
  const personal = d.text('describe', 'alpha', '--source', source, '--origin', 'self-developed');
  assert.match(personal, /other +common +visible +1 +self-developed/);
  assert.doesNotMatch(personal, /shared/);
  const rule = f.put(path.join(f.root, 'writing.toml'), '[rules]\nfile="AGENTS.writing.md"\n');
  assert.deepEqual(d.incomplete('apply', '--source', rule), [
    { kind: 'rules', name: 'AGENTS.writing.md', reason: 'no-verified-portable-location' },
  ]);
  assert.equal(d.invoke('apply', '--source', rule, '--expect', 'unknown').status, 2);
  assert.equal(fs.existsSync(d.control), false);
  d.nativeUnchanged();
});

test('rejects hostile archive members, sensitive files, symlink targets and source collisions', supported, t => {
  const f = fixture(t), b = f.device('receiver');
  const zip = (member, mode = 0o100600) => {
    const file = path.join(f.root, 'attack-' + Math.random() + '.zip');
    const make = spawnSync('/usr/bin/python3', ['-I', '-c',
      'import sys, zipfile; z = zipfile.ZipFile(sys.argv[1], "w"); i=zipfile.ZipInfo(sys.argv[2]); i.external_attr=int(sys.argv[3])<<16; z.writestr("acm/config.toml", "version = 2"); z.writestr(i, "bad"); z.close()',
      file, member, String(mode)], { encoding: 'utf8' });
    assert.equal(make.status, 0, make.stderr);
    return file;
  };
  for (const [name, mode] of [['../escape'], ['.codex/auth.json'], ['skills/name/credentials.json'], ['skills/name/SKILL.md', 0o120777]]) {
    const fail = b.invoke('import', '--source', zip(name, mode), '-f');
    assert.equal(fail.status, 2, fail.stderr || fail.stdout);
    assert.equal(fs.existsSync(b.control), false);
  }
  exportSample(f);
  fs.mkdirSync(b.skills, { recursive: true, mode: 0o700 });
  fs.symlinkSync(path.join(b.home, '.codex'), path.join(b.skills, 'shared'));
  const imported = b.run('import', '--source', f.archive, '-f');
  assert.equal(imported.results.find(row => row.kind === 'skill').reason, 'unsafe-local-resource');
  assert.equal(b.text('list', '--names'), '');
  b.nativeUnchanged();
});
