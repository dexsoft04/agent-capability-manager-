import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/acm.mjs', import.meta.url));
const linux = { skip: process.platform !== 'linux' };
function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-distribute-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const source = path.join(tmp, 'source');
  const put = (file, content) => {
    const target = path.join(source, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
    return target;
  };
  put('acm/config.toml', 'version=2\n[rules]\nfile="AGENTS.md"\n');
  put('rules/AGENTS.md', 'First edition.\n');
  put('acm/profiles/demo.toml', '[instructions]\nfile="sample.md"\n[skills]\nvisible=["sample", "project-only"]\n');
  put('instructions/sample.md', 'Sample.\n');
  put('skills/third-party/sample/SKILL.md', '---\nname: sample\ndescription: Demo.\n---\n');
  put('skills/references/gate.md', 'Example.\n');
  fs.symlinkSync('../../references/gate.md', path.join(source, 'skills/third-party/sample/gate.md'));
  put('agentic-config/example/device.toml', 'not distributed');
  put('skills/active/legacy/SKILL.md', 'not distributed');
  put('mcp/codex/config.toml', '[mcp_servers.demo]\ncommand="__ABSOLUTE_NPX__"\n');
  put('hooks/codex/config.toml', 'script="__NATIVE_HOOK_SCRIPT__"\n');
  put('hooks/personal/session_start_audit.py', 'raise RuntimeError()\n');
  const device = id => {
    const home = path.join(tmp, id);
    fs.mkdirSync(home, { mode: 0o700 });
    function invoke(...args) {
      return spawnSync(process.execPath, [cli, ...args], { cwd: tmp, env: { HOME: home, PATH: process.env.PATH },
        encoding: 'utf8', timeout: 16000 });
    }
    return { home, invoke, run(...args) {
      const result = invoke(...args);
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout);
    }, refuse(...args) {
      const result = invoke(...args);
      assert.equal(result.status, 2, result.stdout);
    } };
  };
  return { tmp, source, put, device };
}

test('one portable bundle installs on two devices without transferring authority', linux, t => {
  const { tmp, source, device } = fixture(t);
  const a = device('a'), b = device('b');
  const file = path.join(tmp, 'assets.zip');
  const { sha256 } = a.run('pack', '--source', source, '--output', file);
  const args = ['install', '--source', file, '--expect', sha256, '--npx', '/usr/bin/true'];
  a.refuse('install', '--source', file, '--expect', '0'.repeat(64));
  a.refuse('install', '--source', 'https://example.invalid/asset.zip');
  assert.equal(a.run(...args, '--dry-run').status, 'preview');
  assert.deepEqual(fs.readdirSync(a.home), []);
  for (const d of [a, b]) {
    const result = d.run(...args);
    assert.equal(result.sha256, sha256);
    assert.deepEqual(result.externalSkills, ['project-only']);
    assert.equal(result.status, 'installed');
    const installed = path.dirname(result.policyRoot);
    assert.equal(fs.realpathSync(path.join(d.home, '.agents/acm')), result.policyRoot);
    assert.equal(fs.realpathSync(path.join(d.home, '.local/bin/acm')), cli);
    assert.equal(fs.readFileSync(path.join(installed, 'skills/third-party/sample/gate.md'), 'utf8'), 'Example.\n');
    assert.ok(fs.readFileSync(path.join(installed, 'bindings/hooks/config.toml'), 'utf8').includes(installed));
    assert.ok(fs.readFileSync(path.join(installed, 'bindings/mcp/config.toml'), 'utf8').includes('/usr/bin/true'));
    for (const name of ['agentic-config', 'skills/active']) assert.equal(fs.existsSync(path.join(installed, name)), false);
    for (const name of ['.codex', '.agents/skills']) assert.equal(fs.existsSync(path.join(d.home, name)), false);
    assert.equal(d.run('preview', '--acm-profile', 'demo').assembly.instructions.file, 'sample.md');
    assert.equal(d.run('update', '--expect', sha256).status, 'unchanged');
    assert.doesNotMatch(fs.readFileSync(result.deviceFile, 'utf8'), /instructionApprovals|allowedWorkspaces|acmProfiles/);
  }
});

test('update validates first, retains the old release, preserves approvals and rejects local drift', linux, t => {
  const { source, put, device } = fixture(t);
  const d = device('one'), first = d.run('install', '--source', source);
  fs.appendFileSync(first.deviceFile, '\n# Device note.\n');
  const pinned = fs.readFileSync(first.deviceFile);
  const doc = path.join(first.policyRoot, '../rules/AGENTS.md');
  put('acm/profiles/demo.toml', 'invalid = true\n');
  d.refuse('update');
  assert.equal(fs.readFileSync(doc, 'utf8'), 'First edition.\n');
  put('acm/profiles/demo.toml', '# inherit\n');
  put('rules/AGENTS.md', 'Second edition.\n');
  const second = d.run('update');
  assert.equal(second.previous, first.sha256);
  assert.equal(fs.readFileSync(doc, 'utf8'), 'Second edition.\n');
  const restored = d.run('update', '--source', path.join(second.backup, '07_AI-Assets'), '--expect', first.sha256);
  assert.equal(restored.sha256, first.sha256);
  assert.equal(fs.readFileSync(doc, 'utf8'), 'First edition.\n');
  assert.deepEqual(fs.readFileSync(first.deviceFile), pinned);
  fs.appendFileSync(doc, 'local');
  d.refuse('update', '--source', source);
  assert.ok(fs.readFileSync(doc, 'utf8').endsWith('local'));
});

test('foreign links and out-of-tree bundle entries fail before activation', linux, t => {
  const { source, put, device } = fixture(t);
  const a = device('a');
  fs.mkdirSync(path.join(a.home, '.agents/acm'), { recursive: true });
  a.refuse('install', '--source', source);
  assert.ok(fs.lstatSync(path.join(a.home, '.agents/acm')).isDirectory());
  const b = device('b');
  fs.symlinkSync('../../agentic-config/example/device.toml', path.join(source, 'skills/third-party/outside'));
  b.refuse('install', '--source', source);
  assert.deepEqual(fs.readdirSync(b.home), []);
  put('acm/device.toml', 'version=1\n');
  b.refuse('pack', '--source', source, '--output', path.join(b.home, 'out.zip'));
  assert.deepEqual(fs.readdirSync(b.home), []);
});

test('an update preserves installed skill discovery and rejects disappeared or renamed skills', linux, t => {
  const { source, put, device } = fixture(t);
  const d = device('one');
  d.run('install', '--source', source);
  const link = d.run('link-skill', '--kind', 'third-party', '--id', 'sample');
  const original = fs.readlinkSync(link.entry);
  const skill = 'skills/third-party/sample/SKILL.md';
  put(skill, '---\nname: sample\ndescription: New.\n---\n');
  assert.equal(d.run('update').status, 'updated');
  assert.equal(fs.readlinkSync(link.entry), original);
  put(skill, '---\nname: other\ndescription: Broken.\n---\n');
  d.refuse('update');
  fs.unlinkSync(path.join(source, skill));
  d.refuse('update');
  assert.match(fs.readFileSync(path.join(link.entry, 'SKILL.md'), 'utf8'), /New/);
});

test('archives cannot add device settings, alias a path or escape the release', linux, t => {
  const { tmp, device } = fixture(t);
  const target = device('recipient');
  for (const name of ['acm/device.toml', 'rules/../outside', '../outside', 'rules/agents.md', 'mcp/.env']) {
    const bundle = path.join(tmp, 'untrusted.zip');
    const result = spawnSync('/usr/bin/python3', ['-IBS', '-c', `
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'w') as z:
    for name, data in [('acm/config.toml', 'version=2'), ('rules/AGENTS.md', 'rule'), (sys.argv[2], 'invalid')]:
        entry = zipfile.ZipInfo(name)
        entry.external_attr = 0o100600 << 16
        z.writestr(entry, data)
`, bundle, name]);
    assert.equal(result.status, 0);
    target.refuse('install', '--source', bundle);
    assert.deepEqual(fs.readdirSync(target.home), []);
  }
});
