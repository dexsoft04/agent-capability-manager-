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
  function device(name, searchPath = '/usr/bin:/bin') {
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
      env: { HOME: home, PATH: searchPath, CODEX_HOME: path.dirname(native) },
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

function boundLocations(f, d, sources = {}) {
  const roots = Object.fromEntries(['rules', 'instructions', 'workflows', 'mcp', 'subagents']
    .map(kind => [kind, path.join(d.home, 'portable-documents', kind + '-files')]));
  const section = (label, values) => `[${label}]\n` + Object.entries(values)
    .map(([key, p]) => `${key} = ${JSON.stringify(p)}\n`).join('');
  const file = f.put(path.join(d.home, 'locations.toml'), section('roots', roots) + section('sources', sources));
  return { roots, file, args: ['--locations', file] };
}

function definitions(f) {
  const library = path.join(f.root, 'provided-material');
  const sources = Object.fromEntries(['rules', 'instructions', 'workflows', 'mcp', 'subagents']
    .map(kind => [kind, path.join(library, kind)]));
  f.put(path.join(sources.rules, 'AGENTS.md'), 'Public rules. See [shared](reference.md).\n');
  f.put(path.join(sources.rules, 'AGENTS.alpha.md'), 'Alpha rules. See [shared][guide].\n\n[guide]: reference.md\n');
  f.put(path.join(sources.rules, 'reference.md'), 'One common rule reference.\n');
  f.put(path.join(sources.instructions, 'brief.md'), 'Separate developer brief.\n');
  f.put(path.join(sources.workflows, 'review/WORKFLOW.md'), 'Review workflow. Read [checklist](checklist.md).\n');
  f.put(path.join(sources.workflows, 'review/checklist.md'), 'Review checklist.\n');
  f.put(path.join(sources.mcp, 'catalog.mcp.toml'), '[mcp_servers.catalog]\nurl = "https://catalog.example.invalid/mcp"\nenabled_tools = ["list"]\n');
  f.put(path.join(sources.subagents, 'reviewer.toml'), 'name = "reviewer"\ndescription = "Reviews portable documents."\n' +
    'developer_instructions = "Review the provided documents."\nsandbox_mode = "read-only"\n');
  const common = f.put(path.join(library, 'config.toml'), 'version = 2\n[rules]\nfile = "AGENTS.md"\n' +
    '[instructions]\nfile = "brief.md"\n[workflows]\nexplicit = ["review"]\n[mcp]\nenabled = ["catalog"]\n[subagents]\nenabled = ["reviewer"]\n');
  fs.appendFileSync(f.alpha, '\n[rules]\nfile = "AGENTS.alpha.md"\n');
  return { common, sources };
}

test('exports a complete mixed environment, deduplicates documents and resolves different receiving locations', supported, t => {
  const f = fixture(t), seed = f.device('mixed-seed'), receiver = f.device('mixed-receiver');
  const { common, sources } = definitions(f);
  const from = boundLocations(f, seed, sources), to = boundLocations(f, receiver);
  seed.run('apply', '--source', f.alpha, '--common', common, '--assets', f.assets, ...from.args);
  const reused = seed.run('apply', '--source', f.beta, ...from.args).reused;
  assert.ok(reused.includes('rules/reference.md') && reused.includes('mcp/catalog.mcp.toml') && reused.includes('shared'));
  assert.equal(seed.run('check', 'alpha', ...from.args).status, 'ready');
  assert.equal(seed.run('check', 'beta', ...from.args).status, 'ready');

  const exportReport = seed.run('export', '--output', f.archive, ...from.args);
  assert.equal(exportReport.files, 14);
  const inspected = spawnSync('/usr/bin/python3', ['-I', '-c',
    'import sys,zipfile,json; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps(z.namelist())); assert not any(sys.argv[2].encode() in z.read(i) for i in z.namelist())',
    f.archive, seed.home], { encoding: 'utf8' });
  assert.equal(inspected.status, 0, inspected.stderr);
  const members = JSON.parse(inspected.stdout);
  assert.equal(members.filter(name => name === 'rules/reference.md').length, 1);
  assert.ok(!members.some(name => /locations|receipt|native|auth/.test(name)));

  const baseline = receiver.run('import', '--source', f.archive, ...to.args);
  assert.deepEqual(baseline.incomplete, []);
  assert.equal(receiver.run('check', 'alpha', ...to.args).status, 'ready');
  assert.equal(receiver.run('check', 'beta', ...to.args).status, 'ready');
  for (const [kind, file] of [['rules', 'AGENTS.md'], ['rules', 'AGENTS.alpha.md'], ['rules', 'reference.md'],
    ['instructions', 'brief.md'], ['workflows', 'review/checklist.md'], ['mcp', 'catalog.mcp.toml'], ['subagents', 'reviewer.toml']]) {
    assert.deepEqual(fs.readFileSync(path.join(from.roots[kind], file)), fs.readFileSync(path.join(to.roots[kind], file)));
  }
  assert.equal(fs.existsSync(path.join(receiver.home, '.codex/AGENTS.md')), false);
  assert.equal(fs.existsSync(path.join(receiver.home, '.codex/agents/reviewer.toml')), false);
  assert.equal(fs.existsSync(path.join(receiver.home, '.agents/acm/mcp')), false);
  assert.equal(receiver.invoke('undo-import', baseline.id).status, 2);
  assert.equal(receiver.text('list', '--names'), 'alpha\nbeta\n');
  const later = f.put(path.join(f.root, 'later.toml'), '# Later operator environment inheriting the common layer.\n');
  receiver.run('apply', '--source', later, ...to.args);
  const kept = receiver.run('undo-import', baseline.id, ...to.args).results;
  assert.equal(kept.find(row => row.kind === 'rules' && row.name === 'reference.md').status, 'shared-kept');
  assert.equal(kept.find(row => row.kind === 'workflows' && row.name === 'review/checklist.md').status, 'shared-kept');
  assert.equal(kept.find(row => row.kind === 'mcp').status, 'shared-kept');
  assert.equal(receiver.run('check', 'later', ...to.args).status, 'ready');
  receiver.run('remove', 'later');
  assert.ok(receiver.run('undo-import', baseline.id, ...to.args).results.every(row => row.status === 'removed'));
  assert.equal(receiver.text('list', '--names'), '');
  seed.nativeUnchanged();
  receiver.nativeUnchanged();
});

test('forces eligible mixed conflicts, preserves later edits and requires a local binding to undo', supported, t => {
  const f = fixture(t), seed = f.device('force-seed'), receiver = f.device('force-receiver');
  const { common, sources } = definitions(f), from = boundLocations(f, seed, sources), to = boundLocations(f, receiver);
  seed.run('apply', '--source', f.alpha, '--common', common, '--assets', f.assets, ...from.args);
  seed.run('apply', '--source', f.beta, ...from.args);
  seed.run('export', '--output', f.archive, ...from.args);
  const oldRule = f.put(path.join(to.roots.rules, 'AGENTS.alpha.md'), 'Operator version.\n');
  const oldRole = f.put(path.join(to.roots.subagents, 'reviewer.toml'), 'name="reviewer"\ndescription="Old role."\ndeveloper_instructions="Keep old text."\n');
  fs.chmodSync(oldRule, 0o640);

  const conflicted = receiver.run('import', '--source', f.archive, ...to.args);
  assert.ok(conflicted.incomplete.some(row => row.name === 'alpha'));
  assert.equal(fs.readFileSync(oldRule, 'utf8'), 'Operator version.\n');
  assert.equal(receiver.text('list', '--names'), '');

  const forced = receiver.run('import', '--source', f.archive, '-f', ...to.args);
  assert.equal(receiver.text('list', '--names'), 'alpha\nbeta\n');
  assert.deepEqual(forced.sharedImpact.find(row => row.kind === 'rules').profiles, ['alpha']);
  assert.deepEqual(forced.sharedImpact.find(row => row.kind === 'subagents').profiles, ['alpha', 'beta']);
  fs.appendFileSync(oldRole, '# Operator edit after import.\n');
  const undo = receiver.run('undo-import', forced.id, ...to.args);
  assert.equal(undo.results.find(row => row.kind === 'rules' && row.name === 'AGENTS.alpha.md').status, 'restored');
  assert.equal(undo.results.find(row => row.kind === 'subagents').status, 'changed-kept');
  assert.equal(fs.readFileSync(oldRule, 'utf8'), 'Operator version.\n');
  assert.equal(fs.statSync(oldRule).mode & 0o777, 0o640);
  assert.match(fs.readFileSync(oldRole, 'utf8'), /Operator edit after import/);
  receiver.nativeUnchanged();
});

test('checks MCP program separately without executing it and reports an unportable Hook independently', supported, t => {
  const f = fixture(t), bin = path.join(f.root, 'isolated-bin');
  const seed = f.device('stdio-seed', bin + ':/usr/bin:/bin'), receiver = f.device('stdio-receiver', bin + ':/usr/bin:/bin');
  const from = boundLocations(f, seed), to = boundLocations(f, receiver);
  f.put(seed.config, 'version=2\n');
  f.put(path.join(seed.control, 'profiles/wire.toml'), '[mcp]\nenabled=["wire"]\n');
  const mcp = f.put(path.join(from.roots.mcp, 'wire.mcp.toml'), '[mcp_servers.wire]\ncommand="acm-fixture-missing-program"\nenv_vars=["ACCESS_TOKEN"]\n');
  assert.deepEqual(seed.incomplete('check', 'wire', ...from.args), [
    { kind: 'mcp', name: 'wire', reason: 'missing-mcp-executable', file: 'wire.mcp.toml', detail: 'acm-fixture-missing-program' },
  ]);
  seed.run('export', '--output', f.archive, ...from.args);
  const report = receiver.run('import', '--source', f.archive, ...to.args);
  assert.ok(fs.existsSync(path.join(to.roots.mcp, 'wire.mcp.toml')));
  assert.equal(receiver.text('list', '--names'), '');
  assert.equal(report.incomplete[0].missing[0].reason, 'missing-mcp-executable');

  const hook = f.put(path.join(f.root, 'hook.toml'), '[hooks]\nenabled=["local_hook"]\n');
  assert.equal(receiver.incomplete('apply', '--source', hook, ...to.args)[0].reason, 'hook-needs-portable-registration-and-dependencies');
  const program = f.put(path.join(bin, 'acm-fixture-missing-program'), '#!/bin/sh\nprintf ran > "$HOME/mcp-ran"\n');
  fs.chmodSync(program, 0o700);
  assert.equal(seed.run('check', 'wire', ...from.args).status, 'ready');
  assert.deepEqual(receiver.run('import', '--source', f.archive, ...to.args).incomplete, []);
  assert.equal(receiver.run('check', 'wire', ...to.args).status, 'ready');
  assert.equal(fs.existsSync(path.join(seed.home, 'mcp-ran')), false);
  assert.equal(fs.existsSync(path.join(receiver.home, 'mcp-ran')), false);
  assert.ok(fs.existsSync(mcp));
  receiver.nativeUnchanged();
});

test('rejects private and active targets, path-escaping document dependencies and inline MCP secrets', supported, t => {
  const f = fixture(t), seed = f.device('safe-seed'), receiver = f.device('safe-receiver');
  const { common, sources } = definitions(f), from = boundLocations(f, seed, sources);
  const hookArchive = path.join(f.root, 'protected-boundaries.zip');
  f.put(path.join(sources.rules, 'reference.md'), 'Unexpected [private](../../.codex/auth.json).\n');
  assert.equal(seed.incomplete('apply', '--source', f.alpha, '--common', common, '--assets', f.assets, ...from.args)
    .find(row => row.kind === 'rules').reason, 'nonportable-dependency');
  f.put(path.join(sources.rules, 'reference.md'), 'Legitimate reference.\n');
  const mcp = path.join(sources.mcp, 'catalog.mcp.toml');
  fs.writeFileSync(mcp, '[mcp_servers.catalog]\ncommand="true"\n[mcp_servers.catalog.env]\nOPENAI_API_KEY="synthetic-test-only"\n');
  assert.equal(seed.incomplete('apply', '--source', f.alpha, '--common', common, '--assets', f.assets, ...from.args)
    .find(row => row.kind === 'mcp').reason, 'invalid-definition');
  fs.writeFileSync(mcp, '[mcp_servers.catalog]\ncommand="true"\n');
  seed.run('apply', '--source', f.alpha, '--common', common, '--assets', f.assets, ...from.args);
  seed.run('export', '--output', hookArchive, ...from.args);

  const badNative = f.put(path.join(receiver.home, 'unsafe.toml'),
    `[roots]\nrules = ${JSON.stringify(path.join(receiver.home, '.codex'))}\n`);
  assert.equal(receiver.invoke('import', '--source', hookArchive, '--locations', badNative, '-f').status, 2);
  assert.equal(fs.existsSync(receiver.control), false);
  const project = path.join(receiver.home, 'project');
  f.put(path.join(project, '.git/HEAD'), 'synthetic Git marker');
  const inGit = f.put(path.join(receiver.home, 'git-target.toml'),
    `[roots]\nrules = ${JSON.stringify(path.join(project, 'docs'))}\n`);
  const rejected = receiver.run('import', '--source', hookArchive, '--locations', inGit, '-f');
  assert.ok(rejected.results.some(row => row.kind === 'rules' && row.action === 'skipped'));
  assert.equal(fs.existsSync(path.join(project, 'docs/AGENTS.md')), false);
  assert.equal(receiver.text('list', '--names'), '');
  receiver.nativeUnchanged();
});
