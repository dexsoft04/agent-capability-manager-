import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readUserConfig } from '../core/config.mjs';

const cli = fileURLToPath(new URL('../bin/acm.mjs', import.meta.url));
const windows = process.platform === 'win32';
const supported = { skip: !windows && !['linux', 'darwin'].includes(process.platform) };
function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'acm-distribute-'));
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
  put('acm/profiles/demo.toml', '[instructions]\nfile="sample.md"\n[skills]\nvisible=["sample", "project-only"]\n' +
    '[skills.descriptions]\nsample="核对示例材料。"\n');
  put('instructions/sample.md', 'Sample.\n');
  put('skills/third-party/sample/SKILL.md', '---\nname: sample\ndescription: Demo.\n---\n');
  put('skills/references/gate.md', 'Example.\n');
  fs.symlinkSync('../../references/gate.md', path.join(source, 'skills/third-party/sample/gate.md'));
  put('agentic-config/example/device.toml', 'not distributed');
  put('skills/active/legacy/SKILL.md', 'not distributed');
  put('mcp/codex/config.toml', '[mcp_servers.demo]\ncommand="__ABSOLUTE_NPX__"\n');
  put('hooks/codex/config.toml', '[[hooks.SessionStart]]\n[[hooks.SessionStart.hooks]]\ntype="command"\ncommand=\'python3 "__NATIVE_HOOK_SCRIPT__"\'\n');
  put('hooks/personal/session_start_audit.py', 'raise RuntimeError()\n');
  const device = id => {
    const home = path.join(tmp, id);
    fs.mkdirSync(home, { mode: 0o700 });
    function invoke(...args) {
      return spawnSync(process.execPath, [cli, ...args], { cwd: tmp, env: { HOME: home, USERPROFILE: home,
        PATH: process.env.PATH, ...(windows && { SystemRoot: process.env.SystemRoot, TEMP: tmp, TMP: tmp }) },
        encoding: 'utf8', timeout: 16000 });
    }
    return { home, invoke, run(...args) {
      const result = invoke(...args.filter(arg => arg !== '--json'), '--json');
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout);
    }, refuse(...args) {
      const result = invoke(...args);
      assert.equal(result.status, 2, result.stdout);
    } };
  };
  return { tmp, source, put, device };
}

test('one local directory installs on two devices without transferring authority', supported, t => {
  const { source, device } = fixture(t);
  const a = device('a'), b = device('b');
  const { sha256 } = a.run('install', '--source', source, '--dry-run');
  const args = ['install', '--source', source, '--expect', sha256, ...(windows ? [] : ['--npx', '/usr/bin/true'])];
  a.refuse('install', '--source', source, '--expect', '0'.repeat(64));
  assert.equal(a.run(...args, '--dry-run').status, 'preview');
  assert.deepEqual(fs.readdirSync(a.home), []);
  for (const d of [a, b]) {
    const result = d.run(...args);
    assert.equal(result.sha256, sha256);
    assert.deepEqual(result.externalSkills, ['project-only']);
    assert.equal(result.status, 'installed');
    const installed = path.dirname(result.policyRoot);
    assert.equal(installed, path.join(d.home, '.local/share/acm/assets'));
    assert.equal(fs.existsSync(path.join(installed, '07_AI-Assets')), false);
    assert.equal(fs.realpathSync(path.join(d.home, '.agents/acm')), result.policyRoot);
    if (windows) {
      assert.ok(fs.readFileSync(path.join(d.home, '.local/bin/acm.cmd'), 'utf8').includes(cli));
      assert.deepEqual(result.pendingBindings, ['mcp']);
      assert.match(fs.readFileSync(path.join(installed, 'bindings/hooks/config.toml'), 'utf8'), /python\.exe.*session_start_audit\.py/i);
    } else {
      assert.equal(fs.realpathSync(path.join(d.home, '.local/bin/acm')), cli);
      assert.ok(fs.readFileSync(path.join(installed, 'bindings/hooks/config.toml'), 'utf8').includes(installed));
      assert.ok(fs.readFileSync(path.join(installed, 'bindings/mcp/config.toml'), 'utf8').includes('/usr/bin/true'));
    }
    assert.equal(fs.readFileSync(path.join(installed, 'skills/third-party/sample/gate.md'), 'utf8'), 'Example.\n');
    for (const name of ['agentic-config', 'skills/active']) assert.equal(fs.existsSync(path.join(installed, name)), false);
    for (const name of ['.codex', '.agents/skills']) assert.equal(fs.existsSync(path.join(d.home, name)), false);
    assert.equal(d.run('preview', '--json', '--env', 'demo').assembly.instructions.file, 'sample.md');
    const preview = d.invoke('preview', '--env', 'demo');
    assert.equal(preview.status, 0, preview.stderr);
    assert.match(preview.stdout, /sample +Auto +核对示例材料。/);
    assert.equal(d.run('update', '--expect', sha256).status, 'unchanged');
    assert.doesNotMatch(fs.readFileSync(result.deviceFile, 'utf8'), /instructionApprovals|allowedWorkspaces|acmProfiles/);
  }
});

test('Codex Hook templates bind the exact script named by each TOML command', supported, t => {
  const { source, put, device } = fixture(t);
  const scriptConfig = names => names.map(name => '[[hooks.SessionStart]]\n[[hooks.SessionStart.hooks]]\n' +
    'type="command"\ncommand=\'python3 "__NATIVE_HOOK_SCRIPT__(' + name + ')"\'\n').join('\n');
  const config = 'hooks/codex/config.toml';
  put('hooks/personal/check_start.py', '# Test fixture.\n');
  put('hooks/personal/probes/check_again.py', '# Test fixture.\n');
  put(config, scriptConfig(['check_start.py', 'probes/check_again.py']));
  const good = device('exact');
  const result = good.run('install', '--source', source);
  const installed = path.dirname(result.policyRoot);
  const bound = readUserConfig(path.join(installed, 'bindings/hooks/config.toml'), 'hooks');
  const commands = bound.hooks.SessionStart.map(group => group.hooks[0].command.replaceAll('\\', '/'));
  const scripts = ['check_start.py', 'probes/check_again.py'];
  for (const [index, name] of scripts.entries()) assert.ok(commands[index].endsWith(
    '"' + path.join(installed, 'hooks/personal', name).replaceAll('\\', '/') + '"'));
  assert.equal(fs.readFileSync(path.join(source, config), 'utf8'), scriptConfig(scripts));
  assert.equal(good.run('update').status, 'unchanged');

  const invalid = device('invalid');
  for (const name of ['../check_start.py', 'unlisted.py', '']) {
    put(config, scriptConfig([name]));
    invalid.refuse('install', '--source', source);
    assert.deepEqual(fs.readdirSync(invalid.home), []);
  }
});

test('update validates first, retains the old release, preserves approvals and rejects local drift', supported, t => {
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
  const restored = d.run('update', '--source', second.backupAssetRoot, '--expect', first.sha256);
  assert.equal(restored.sha256, first.sha256);
  assert.equal(fs.readFileSync(doc, 'utf8'), 'First edition.\n');
  assert.deepEqual(fs.readFileSync(first.deviceFile), pinned);
  fs.appendFileSync(doc, 'local');
  d.refuse('update', '--source', source);
  assert.ok(fs.readFileSync(doc, 'utf8').endsWith('local'));
});

test('asset updates preserve a verified prebuilt launcher and reject unknown replacements', { skip: windows || supported.skip }, t => {
  const { tmp, source, put, device } = fixture(t);
  const d = device('prebuilt');
  d.run('install', '--source', source);
  const parent = process.platform === 'darwin' ? 'Library/Application Support' : '.local/share';
  const program = path.join(d.home, parent, 'acm-program');
  const revision = '3'.repeat(40);
  const release = path.join(program, 'releases', revision);
  const launcher = path.join(program, 'bin/acm');
  const alias = path.join(d.home, '.local/bin/acm');
  const target = launcher.includes(' ') ? "'" + launcher + "'" : launcher;
  const launcherContents = '#!/bin/sh\nexec ' + target + ' "$@"\n';
  const repository = path.dirname(path.dirname(cli));
  const installedCli = path.join(release, 'bin/acm.mjs');
  fs.mkdirSync(path.dirname(launcher), { recursive: true, mode: 0o700 });
  fs.copyFileSync(path.join(repository, 'packaging/prebuilt/acm'), launcher);
  fs.chmodSync(launcher, 0o755);
  fs.mkdirSync(release, { recursive: true, mode: 0o700 });
  for (const folder of ['bin', 'core']) {
    fs.cpSync(path.join(repository, folder), path.join(release, folder), { recursive: true });
    fs.chmodSync(path.join(release, folder), 0o700);
  }
  fs.chmodSync(installedCli, 0o600);
  fs.chmodSync(path.join(release, 'core/distribution.mjs'), 0o600);
  const files = Object.fromEntries(['bin/acm.mjs', 'core/distribution.mjs'].map(name => [name,
    createHash('sha256').update(fs.readFileSync(path.join(release, name))).digest('hex')]));
  fs.writeFileSync(path.join(release, 'release.json'), JSON.stringify({ revision, platform: process.platform, arches: [process.arch], files }),
    { mode: 0o600 });
  fs.writeFileSync(path.join(program, 'format'), 'acm-program-v1\n', { mode: 0o600 });
  fs.writeFileSync(path.join(program, 'current'), revision + '\n', { mode: 0o600 });
  fs.unlinkSync(alias);
  const invoke = (...args) => spawnSync(process.execPath, [installedCli, 'update', '--source', source, '--json', ...args],
    { cwd: tmp, env: { HOME: d.home, PATH: process.env.PATH }, encoding: 'utf8', timeout: 16000 });
  const update = (...args) => {
    const actual = invoke(...args);
    assert.equal(actual.status, 0, actual.stderr);
    return JSON.parse(actual.stdout);
  };
  fs.writeFileSync(alias, launcherContents, { mode: 0o755 });
  const preview = update('--dry-run');
  put('rules/AGENTS.md', 'Replacement edition.\n');
  assert.equal(invoke('--expect', preview.sha256).status, 2);
  assert.equal(update('--expect', update('--dry-run').sha256).status, 'updated');
  assert.equal(fs.readFileSync(alias, 'utf8'), launcherContents);
  fs.writeFileSync(alias, launcherContents + '# Different wrapper.\n');
  assert.equal(invoke('--dry-run').status, 2);
  assert.match(fs.readFileSync(alias, 'utf8'), /Different wrapper/);
  fs.unlinkSync(alias);
  fs.symlinkSync(launcher, alias);
  assert.equal(update('--dry-run').status, 'preview');
  fs.unlinkSync(alias);
  assert.equal(update().status, 'unchanged');
  assert.equal(fs.existsSync(alias), false);
  fs.writeFileSync(path.join(program, 'current'), '4'.repeat(40) + '\n');
  assert.equal(invoke('--dry-run').status, 2);
  assert.equal(fs.existsSync(alias), false);
});

test('a pinned reconciliation preserves unrelated drift and can restore the exact previous receipt', { skip: windows || supported.skip }, t => {
  const { source, put, device, tmp } = fixture(t);
  const skill = 'skills/personal/review/SKILL.md';
  const sidecar = 'skills/personal/review/agents/openai.yaml';
  const old = '---\nname: review\ndescription: Review.\n---\nDevice text.\n';
  const updated = old.replace('---\nDevice', 'disable-model-invocation: true\n---\nDevice');
  const sidecarBytes = 'policy:\n  allow_implicit_invocation: false\n';
  put(skill, old);
  const d = device('scoped');
  const initial = d.run('install', '--source', source);
  const installed = path.dirname(initial.policyRoot);
  const receiptFile = path.join(installed, 'receipt.json');
  const receipt = fs.readFileSync(receiptFile);
  const other = path.join(installed, 'rules/AGENTS.md');
  fs.appendFileSync(other, 'Local variation.\n');
  const priorRules = fs.readFileSync(other);
  const retainedDevice = fs.readFileSync(initial.deviceFile);
  const digest = data => createHash('sha256').update(data).digest('hex');
  function tree() {
    const hash = createHash('sha256');
    function walk(relative) {
      const file = path.join(installed, relative);
      const stat = fs.lstatSync(file);
      hash.update(JSON.stringify([relative, stat.mode, stat.isDirectory() ? null :
        stat.isSymbolicLink() ? fs.readlinkSync(file) : digest(fs.readFileSync(file))]));
      if (stat.isDirectory()) for (const name of fs.readdirSync(file).sort()) {
        if (!relative && name === 'receipt.json') continue;
        walk(path.join(relative, name));
      }
    }
    walk('');
    return hash.digest('hex');
  }
  const baseline = tree();
  const manifest = path.join(tmp, 'approved.json');
  const plan = { version: 1, receiptSha256: digest(receipt), installedTreeSha256: baseline,
    files: { [skill]: { before: digest(old), after: digest(updated) }, [sidecar]: { before: null, after: digest(sidecarBytes) } } };
  const metadata = JSON.stringify(plan);
  fs.writeFileSync(manifest, metadata, { mode: 0o600 });
  const args = ['update', '--reconcile', manifest, '--source', source, '--expect', digest(metadata)];
  put(skill, updated);
  put(sidecar, sidecarBytes);
  for (const dir of ['.', 'skills', 'skills/personal', 'skills/personal/review', 'skills/personal/review/agents'])
    fs.chmodSync(path.join(source, dir), 0o700);
  fs.chmodSync(path.join(source, skill), 0o600);
  fs.chmodSync(path.join(source, sidecar), 0o600);
  d.refuse('update', '--source', source);
  d.refuse(...args, '--third-party-only');
  d.refuse(...args.slice(0, -2));
  assert.equal(d.run(...args, '--dry-run').status, 'preview');
  fs.appendFileSync(other, 'Parallel edit.\n');
  d.refuse(...args);
  fs.writeFileSync(other, priorRules);
  fs.appendFileSync(receiptFile, ' ');
  d.refuse(...args);
  fs.writeFileSync(receiptFile, receipt);
  const result = d.run(...args);
  assert.equal(result.status, 'reconciled');
  assert.equal(result.tree, tree());
  assert.equal(fs.readFileSync(path.join(installed, skill), 'utf8'), updated);
  assert.equal(fs.readFileSync(path.join(installed, sidecar), 'utf8'), sidecarBytes);
  assert.deepEqual(fs.readFileSync(other), priorRules);
  assert.deepEqual(fs.readFileSync(initial.deviceFile), retainedDevice);
  assert.deepEqual(fs.readFileSync(path.join(result.backup, 'receipt.json')), receipt);
  assert.equal(d.run(...args).status, 'unchanged');
  d.refuse('update');
  const undo = ['update', '--rollback-reconciliation', '--expect', digest(metadata)];
  assert.equal(d.run(...undo, '--dry-run').status, 'preview');
  const backupRules = path.join(result.backup, 'rules/AGENTS.md');
  fs.appendFileSync(backupRules, 'Changed backup.\n');
  d.refuse(...undo);
  fs.writeFileSync(backupRules, priorRules);
  assert.equal(d.run(...undo).status, 'rolled-back');
  assert.deepEqual(fs.readFileSync(receiptFile), receipt);
  assert.equal(tree(), baseline);
  assert.equal(fs.existsSync(path.join(installed, sidecar)), false);
  d.refuse('update', '--source', source);
});

test('foreign links and out-of-tree entries fail before activation', supported, t => {
  const { source, put, device } = fixture(t);
  const a = device('a');
  fs.mkdirSync(path.join(a.home, '.agents/acm'), { recursive: true });
  a.refuse('install', '--source', source);
  assert.ok(fs.lstatSync(path.join(a.home, '.agents/acm')).isDirectory());
  const b = device('b');
  fs.symlinkSync('../../agentic-config/example/device.toml', path.join(source, 'skills/third-party/outside'));
  b.refuse('install', '--source', source);
  assert.deepEqual(fs.readdirSync(b.home), []);
  fs.unlinkSync(path.join(source, 'skills/third-party/outside'));
  put('acm/device.toml', 'version=1\n');
  b.refuse('install', '--source', source);
  assert.deepEqual(fs.readdirSync(b.home), []);
});

test('rules accept a relative link to a selected file in the same root and still reject foreign targets', supported, t => {
  const { source, put, device } = fixture(t);
  const link = path.join(source, 'rules/CLAUDE.md');
  fs.symlinkSync('AGENTS.md', link, 'file');
  const d = device('rule-link');
  const preview = d.run('install', '--source', source, '--dry-run');
  assert.equal(preview.status, 'preview');
  const first = d.run('install', '--source', source, '--expect', preview.sha256);
  assert.equal(first.sha256, preview.sha256);
  const installed = path.dirname(first.policyRoot);
  const claude = path.join(installed, 'rules/CLAUDE.md');
  if (windows) {
    assert.equal(fs.lstatSync(claude).isSymbolicLink(), false);
    assert.equal(JSON.parse(fs.readFileSync(path.join(installed, 'receipt.json'), 'utf8')).expanded['rules/CLAUDE.md'], 'AGENTS.md');
  } else assert.equal(fs.readlinkSync(claude), 'AGENTS.md');
  assert.equal(fs.readFileSync(claude, 'utf8'), 'First edition.\n');
  put('rules/AGENTS.md', 'Second edition.\n');
  const second = d.run('update');
  assert.equal(second.previous, first.sha256);
  assert.equal(fs.readFileSync(claude, 'utf8'), 'Second edition.\n');
  const restored = d.run('update', '--source', second.backupAssetRoot, '--expect', first.sha256);
  assert.equal(restored.sha256, first.sha256);
  assert.equal(fs.readFileSync(claude, 'utf8'), 'First edition.\n');
  assert.equal(d.run('update', '--source', source, '--expect', second.sha256).sha256, second.sha256);

  fs.unlinkSync(link);
  put('rules/.hidden.md', 'Not selected.\n');
  fs.mkdirSync(path.join(source, 'rules/guides'));
  fs.symlinkSync('AGENTS.md', path.join(source, 'rules/ALIAS.md'), 'file');
  const bad = device('foreign');
  for (const [target, type, label] of [[path.join(source, 'rules/AGENTS.md'), 'file', 'absolute path'],
    ['../instructions/sample.md', 'file', 'other root'], ['guides', 'file', 'directory'], [path.join(source, 'rules/guides'), windows ? 'junction' : 'dir', 'directory link'],
    ['.hidden.md', 'file', 'unselected file'], ['ALIAS.md', 'file', 'another link']]) {
    fs.symlinkSync(target, link, type);
    const result = bad.invoke('install', '--source', source, '--json');
    assert.equal(result.status, 2, label + ': ' + result.stdout);
    assert.match(result.stderr, /Invalid asset link|Asset link must point directly to a selected file/, label);
    fs.rmSync(link, { recursive: true, force: true });
    assert.deepEqual(fs.readdirSync(bad.home), [], label);
  }
});

test('an update preserves installed skill discovery and rejects disappeared or renamed skills', supported, t => {
  const { source, put, device } = fixture(t);
  const d = device('one');
  d.run('install', '--source', source);
  const link = d.run('link-skill', '--kind', 'third-party', '--id', 'sample');
  const original = fs.readlinkSync(link.entry);
  const shared = path.join(link.entry, 'gate.md');
  assert.equal(fs.readFileSync(shared, 'utf8'), 'Example.\n');
  assert.equal(fs.lstatSync(shared).isSymbolicLink(), !windows);
  put('skills/references/gate.md', 'Revised.\n');
  const skill = 'skills/third-party/sample/SKILL.md';
  put(skill, '---\nname: sample\ndescription: New.\n---\n');
  assert.equal(d.run('update').status, 'updated');
  assert.equal(fs.readlinkSync(link.entry), original);
  assert.equal(fs.readFileSync(shared, 'utf8'), 'Revised.\n');
  put(skill, '---\nname: other\ndescription: Broken.\n---\n');
  d.refuse('update');
  fs.unlinkSync(path.join(source, skill));
  d.refuse('update');
  assert.match(fs.readFileSync(path.join(link.entry, 'SKILL.md'), 'utf8'), /New/);
});

test('a verified legacy Codex skill link permits installing a different skill without duplicating the legacy entry', supported, t => {
  const { source, put, device } = fixture(t);
  put('skills/third-party/next-skill/SKILL.md', '---\nname: next-skill\ndescription: Test.\n---\n');
  const d = device('one'), release = d.run('install', '--source', source);
  const library = path.join(release.policyRoot, '../skills/third-party');
  const directory = path.join(d.home, '.codex/skills');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const legacy = path.join(directory, 'sample');
  fs.symlinkSync(path.join(library, 'sample'), legacy, windows ? 'junction' : 'dir');
  const next = d.run('link-skill', '--kind', 'third-party', '--id', 'next-skill');
  assert.equal(fs.realpathSync(next.entry), path.join(library, 'next-skill'));
  assert.equal(fs.realpathSync(legacy), path.join(library, 'sample'));
  d.refuse('link-skill', '--kind', 'third-party', '--id', 'sample');
  assert.equal(fs.existsSync(path.join(d.home, '.agents/skills/sample')), false);
  fs.symlinkSync(library, path.join(directory, 'bulk'), windows ? 'junction' : 'dir');
  d.refuse('link-skill', '--kind', 'third-party', '--id', 'next-skill');
});

test('local directories only, including the remembered source', supported, t => {
  const { tmp, source, device } = fixture(t);
  const d = device('recipient');
  const file = path.join(tmp, 'assets.zip');
  fs.writeFileSync(file, 'PK');
  const url = 'https://example.invalid/assets.zip';
  d.refuse('pack', '--source', source, '--output', file);
  d.refuse('install');
  for (const value of [file, url, 'file://' + source, '//server/share', 'http://localhost/']) {
    const result = d.invoke('install', '--source', value, '--expect', '0'.repeat(64));
    assert.equal(result.status, 2);
    assert.match(result.stderr, /local asset directory/);
  }
  assert.deepEqual(fs.readdirSync(d.home), []);
  const initial = d.run('install', '--source', 'source');
  assert.equal(initial.source, source);
  const receipt = path.join(initial.policyRoot, '../receipt.json');
  const record = JSON.parse(fs.readFileSync(receipt));
  for (const value of [url, file]) {
    d.refuse('update', '--source', value);
    fs.writeFileSync(receipt, JSON.stringify({ ...record, source: value }));
    d.refuse('update');
  }
  assert.equal(d.run('update', '--source', source).sha256, initial.sha256);
});

test('source links, ambiguous paths and sensitive entries are rejected', supported, t => {
  const { tmp, source, put, device } = fixture(t);
  const d = device('one');
  fs.symlinkSync(source, path.join(tmp, 'alias'), windows ? 'junction' : 'dir');
  d.refuse('install', '--source', 'alias');
  // On a case-insensitive volume the lowercase path already names AGENTS.md.
  const aliasesRule = fs.existsSync(path.join(source, 'rules/agents.md'));
  for (const name of [...(aliasesRule ? [] : ['rules/agents.md']), 'mcp/auth.json', 'hooks/private.key']) {
    const file = put(name, 'test');
    d.refuse('install', '--source', source);
    fs.unlinkSync(file);
  }
  assert.deepEqual(fs.readdirSync(d.home), []);
});

test('Windows resolves a vetted npx installation without invoking its cmd shim', { skip: !windows }, t => {
  const { tmp, source, device } = fixture(t);
  const d = device('bound'), folder = path.join(tmp, 'local node');
  const shim = path.join(folder, 'npx.cmd'), main = path.join(folder, 'node_modules/npm/bin/npx-cli.js');
  fs.mkdirSync(path.dirname(main), { recursive: true });
  fs.writeFileSync(shim, '@exit /b 42');
  d.refuse('install', '--source', source, '--npx', shim);
  fs.writeFileSync(main, '');
  fs.writeFileSync(path.join(folder, 'node.exe'), '');
  const result = d.run('install', '--source', source, '--npx', shim);
  assert.deepEqual(result.pendingBindings, []);
  const config = fs.readFileSync(path.join(result.policyRoot, '../bindings/mcp/config.toml'), 'utf8');
  assert.ok(config.includes(JSON.stringify(main)));
  assert.ok(config.includes(JSON.stringify(path.join(folder, 'node.exe'))));
  assert.doesNotMatch(config, /\.cmd|__ABSOLUTE_NPX__/);
  assert.equal(d.run('update').status, 'unchanged');
});
