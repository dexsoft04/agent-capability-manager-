import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

const cli = fileURLToPath(new URL('../bin/acm.mjs', import.meta.url));
const supported = { skip: !['linux', 'darwin'].includes(process.platform) };

function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'acm-device-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home'), source = path.join(root, 'source'), work = path.join(root, 'work');
  const store = path.join(home, '.local/share/acm/device-assets'), current = path.join(store, 'current');
  fs.mkdirSync(work);
  function put(base, file, contents, mode = 0o600) {
    const dest = path.join(base, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
    fs.writeFileSync(dest, contents);
    fs.chmodSync(dest, mode);
    return dest;
  }
  function src(file, contents, mode) { return put(source, file, contents, mode); }
  const sentinel = {
    '.codex/config.toml': 'malformed native TOML: not needed for deployment',
    '.codex/hooks.json': 'must remain identical',
    '.codex/auth.json': 'synthetic-auth-bytes',
    '.codex/memories/state': 'synthetic-memory',
    '.agents/skills/prior/SKILL.md': 'native personal skill',
    '.config/acm/device.toml': 'broken device trust config: independent from deployment',
    '.local/bin/acm': 'existing launcher',
  };
  for (const [file, bytes] of Object.entries(sentinel)) put(home, file, bytes);
  const workRule = put(work, 'AGENTS.md', 'workspace stays unchanged');
  const shared = src('acm/config.toml', 'version = 2\n[rules]\nfile="AGENTS.md"\n[hooks]\nrequire_native=true\n');
  const alpha = src('acm/profiles/alpha.toml', '[skills]\nexplicit=["a"]\n[workflows]\nexplicit=["flow"]\n[instructions]\nfile="alpha.md"\n');
  const beta = src('acm/profiles/beta.toml', '[skills]\nvisible=["b"]\n[mcp]\nenabled=["inspect"]\n[subagents]\nenabled=["reviewer"]\n[hooks]\nenabled=["guard"]\n');
  src('acm/profiles/default.toml', '# named independently of the common configuration\n');
  src('rules/AGENTS.md', 'common text');
  src('instructions/alpha.md', 'PRIVATE_FIXTURE_TEXT');
  src('skills/personal/a/SKILL.md', '---\nname: a\ndescription: A.\n---\n');
  src('skills/third-party/b/SKILL.md', '---\nname: b\ndescription: B.\n---\n');
  src('references/shared.md', 'shared bytes');
  for (const folder of ['skills/personal/a', 'skills/third-party/b']) fs.symlinkSync('../../../references/shared.md', path.join(source, folder, 'guide.md'));
  src('workflows/flow/WORKFLOW.md', 'fixture workflow');
  src('mcp/inspect/config.toml', 'fixture, never executed');
  src('hooks/guard/run.sh', 'exit 13\n', 0o700);
  src('agents/reviewer/role.toml', 'fixture role');
  function invoke(args, env = {}) {
    return spawnSync(process.execPath, [cli, ...args], { cwd: work, env: { HOME: home, PATH: '/usr/bin:/bin', ...env },
      encoding: 'utf8', timeout: 16000 });
  }
  function text(...args) {
    const out = invoke(args);
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.stderr, '');
    return out.stdout;
  }
  function run(...args) { return JSON.parse(text(...args)); }
  function refuse(...args) {
    const out = invoke(args);
    assert.equal(out.status, 2, out.stdout);
    return JSON.parse(out.stderr).error;
  }
  function nativeUnchanged() {
    for (const [file, bytes] of Object.entries(sentinel)) assert.equal(fs.readFileSync(path.join(home, file), 'utf8'), bytes);
    assert.equal(fs.readFileSync(workRule, 'utf8'), 'workspace stays unchanged');
  }
  return { root, home, source, work, store, current, shared, alpha, beta, put, src, invoke, text, run, refuse, nativeUnchanged };
}

test('list feeds desc directly on the default and explicit independent TOML sources', supported, t => {
  const f = fixture(t), { text, run } = f;
  fs.symlinkSync(path.join(f.source, 'acm'), path.join(f.home, '.agents/acm'));
  f.src('acm/config.json', '{ "acmProfiles": { "aggregated": {} } }');
  f.src('acm/profiles/old.json', '{}');
  f.src('acm/profiles/broken.toml', 'invalid TOML fixture');

  assert.match(text('list'), /^NAME +DESCRIPTION\nalpha\nbeta\ndefault\n$/);
  const defaultList = text('list', '--names');
  assert.equal(defaultList, 'alpha\nbeta\ndefault\n');
  const name = defaultList.split('\n')[0];
  const desc = text('desc', name);
  assert.equal(desc.split('\n')[0], 'Name: ' + name);
  assert.match(desc, /AGENTS\.md +common/);
  assert.match(desc, /\nSkills:\n  NAME +SOURCE +MODE +VISIBLE +ORIGIN +LAST MODIFIED +DESCRIPTION\n  a +profile +explicit +0 +self-developed/);
  assert.match(desc, /alpha\.md +profile/);
  assert.doesNotMatch(desc, /inspect|reviewer|PRIVATE_FIXTURE_TEXT|synthetic-auth/);
  assert.equal(text('describe', name), desc);
  assert.equal(run('desc', name, '--json').name, name);
  assert.equal(run('list', '--json').profiles.find(row => row.name === 'broken').issue, 'CONFIG_TOML');

  const other = path.join(f.root, 'alternate');
  f.put(other, 'acm/config.toml', 'version=2\n[rules]\nfile="AGENTS.override.md"\n');
  f.put(other, 'acm/profiles/check.toml', '[mcp]\nenabled=["read-only"]\n');
  f.put(other, 'acm/profiles/independent.toml', '[mcp]\nenabled=["other-tool"]\n');
  const selected = ['--source', other];
  const explicit = text('list', '--names', ...selected);
  assert.equal(explicit, 'check\nindependent\n');
  const named = explicit.split('\n')[0];
  const detail = text('desc', named, ...selected);
  assert.match(detail, /AGENTS\.override\.md +common/);
  assert.match(detail, /read-only +profile +enabled/);
  assert.doesNotMatch(detail, /other-tool|alpha\.md/);
  assert.match(f.refuse('desc', 'missing', ...selected).message, /找不到环境「missing」/);
  assert.match(f.refuse('desc', named).message, /找不到环境「check」/);

  const empty = path.join(f.root, 'empty');
  f.put(empty, 'acm/config.toml', 'version=2\n');
  assert.equal(text('list', '--source', empty), '');
  assert.deepEqual(run('list', '--source', empty, '--json').profiles, []);
  assert.ok(!fs.existsSync(f.store));
  f.nativeUnchanged();
});

test('optional English descriptions and aligned columns stay outside the policy and inventory', supported, t => {
  const f = fixture(t), { text, run, source } = f;
  const opts = ['--source', source];
  const preview = ['preview', '--policy', f.shared, '--acm-profile', 'alpha'];
  const oldPlan = run(...preview);
  const oldInventory = run('preview', '--device-sync', '--profile', 'alpha', ...opts);
  const before = fs.readFileSync(f.alpha, 'utf8');
  const metadata = 'Read-only build and shader guidance.';
  const configuration = 'description = "' + metadata + '"\n' + before;
  fs.writeFileSync(f.alpha, configuration);
  assert.deepEqual(run(...preview), oldPlan);
  assert.deepEqual(run('preview', '--device-sync', '--profile', 'alpha', ...opts), oldInventory);

  const name = text('list', '--names', ...opts).split('\n')[0];
  assert.equal(name, 'alpha');
  assert.match(text('list', '--long', ...opts), /^NAME +DESCRIPTION\nalpha +Read-only build and shader guidance\.\nbeta\ndefault\n$/);
  assert.match(text('desc', name, ...opts), /^Name: alpha\nDescription: Read-only build and shader guidance\./);
  assert.doesNotMatch(text('desc', 'beta', ...opts), /Description:/);
  assert.equal(run('desc', name, '--json', ...opts).description, metadata);
  assert.equal(run('list', '--json', ...opts).profiles[0].description, metadata);
  assert.ok(!Object.hasOwn(run('desc', 'beta', '--json', ...opts), 'description'));
  assert.match(f.refuse('list', '--long', '--json', ...opts).message, /cannot be used together/);

  f.src('acm/profiles/redacted.toml', 'description = "hidden-fixture\\u001b[32m"\n');
  assert.doesNotMatch(text('desc', 'redacted', ...opts), /Description:|hidden-fixture|\u001b/);
  assert.doesNotMatch(text('list', '--long', ...opts), /hidden-fixture|PRIVATE_FIXTURE_TEXT|synthetic-auth/);
  assert.doesNotMatch(text('list', '--json', ...opts), /hidden-fixture|PRIVATE_FIXTURE_TEXT|synthetic-auth/);
  assert.ok(!fs.existsSync(f.store));
  f.nativeUnchanged();
});

test('desc reads confined skill metadata and fits independent tables without changing JSON', supported, t => {
  const f = fixture(t), { text, run, source } = f;
  const args = ['--source', source];
  const longSkill = 'fixture-deliberately-long-shader-skill';
  const longMcp = 'fixture-deliberately-long-service-definition';
  const original = fs.readFileSync(f.alpha, 'utf8');
  fs.writeFileSync(f.alpha, original.replace('[skills]\n', `[skills]\nvisible=["${longSkill}"]\ndisabled=["disabled-skill", "missing", "private-link", "unmatched"]\n`) +
    `[mcp]\nenabled=["${longMcp}"]\n`);
  const long = f.src(`skills/third-party/${longSkill}/SKILL.md`,
    `---\nname: ${longSkill}\ndescription: >-\n  Multi-line public field.\n  ${'Keep only the public summary. '.repeat(4)}\n---\nASSET_BODY_HIDDEN\n`);
  fs.utimesSync(long, new Date('2021-01-02T03:04:05Z'), new Date('2021-01-02T03:04:05Z'));
  f.src('skills/personal/disabled-skill/SKILL.md', '---\nname: disabled-skill\n---\n');
  f.src('skills/personal/unmatched/SKILL.md', '---\nname: different-name\ndescription: WRONG_IDENTITY\n---\n');
  fs.mkdirSync(path.join(source, 'skills/personal/private-link'));
  const secret = f.put(f.root, 'private.md', '---\nname: private-link\ndescription: PRIVATE_FILE_HIDDEN\n---\n');
  fs.symlinkSync(secret, path.join(source, 'skills/personal/private-link/SKILL.md'));
  f.src('skills/personal/a/SKILL.md', '---\nname: a\ndescription: "api_key=PRIVATE_VALUE_HIDDEN"\n---\nASSET_BODY_HIDDEN');
  const desc = text('desc', 'alpha', ...args);
  const [header, ...rows] = desc.split('Skills:\n')[1].split('\n\n')[0].split('\n');
  assert.match(header, /NAME +SOURCE +MODE +VISIBLE +ORIGIN +LAST MODIFIED +DESCRIPTION/);
  assert.match(rows.join('\n'), /a +profile +explicit +0 +self-developed +[\d-]+ +-/);
  assert.match(rows.join('\n'), /disabled-skill +profile +disabled +0 +self-developed/);
  assert.match(rows.join('\n'), /fixture-deliberately-long-sha… +profile +visible +1 +third-party +2021-01-02 +Multi-line public field\./);
  assert.match(rows.join('\n'), /private-link +profile +disabled +0 +- +- +-/);
  assert.match(rows.join('\n'), /unmatched +profile +disabled +0 +- +- +-/);
  assert.doesNotMatch(desc, /PRIVATE_|ASSET_BODY_HIDDEN|WRONG_IDENTITY/);
  for (const row of rows) assert.equal(row.indexOf('profile'), header.indexOf('SOURCE'));
  const [mcpHeader, mcpRow] = desc.split('MCP:\n')[1].split('\n');
  assert.equal(mcpRow.indexOf('profile'), mcpHeader.indexOf('SOURCE'));
  assert.equal(mcpHeader.indexOf('SOURCE'), header.indexOf('SOURCE'));
  assert.match(mcpRow, /fixture-deliberately-long-ser…/);
  assert.doesNotMatch(mcpHeader, /VISIBLE/);
  const all = run('desc', 'alpha', '--json', ...args);
  assert.deepEqual(all.entries.skills.find(row => row.id === longSkill),
    { id: longSkill, mode: 'visible', source: 'profile' });
  const self = text('desc', 'alpha', '--origin', 'self-developed', ...args);
  assert.match(self, /disabled-skill/);
  assert.doesNotMatch(self, /fixture-deliberately|missing|private-link|MCP:|Hooks:|Rules:/);
  const third = run('describe', 'alpha', '--json', '--origin', 'third-party', ...args);
  assert.deepEqual(Object.keys(third.entries), ['skills']);
  assert.deepEqual(third.entries.skills.map(row => row.id), [longSkill]);
  assert.deepEqual(third.requireNativeHooks, { value: false, sources: [] });
  assert.match(text('desc', 'default', '--origin', 'third-party', ...args), /No capabilities match origin: third-party/);
  assert.match(f.refuse('desc', 'alpha', '--origin', 'guess', ...args).message, /must be self-developed or third-party/);

  const vault = path.join(f.home, '.local/share/acm/vault/07_AI-Assets');
  fs.mkdirSync(path.dirname(vault), { recursive: true, mode: 0o700 });
  const copied = spawnSync('cp', ['-a', source, vault], { encoding: 'utf8' });
  assert.equal(copied.status, 0, copied.stderr);
  const installed = text('desc', 'alpha', '--source', vault);
  assert.doesNotMatch(installed, /2021-01-02/);
  assert.match(installed, /third-party +- +Multi-line public/);
  f.nativeUnchanged();
});

test('device CLI browses declarations read-only and deploys the selected inventory', supported, t => {
  const f = fixture(t), { run, current, source, store } = f;
  assert.deepEqual(run('list', '--source', source, '--json').profiles, [
    { name: 'alpha', deployed: false }, { name: 'beta', deployed: false }, { name: 'default', deployed: false },
  ]);
  const described = run('describe', 'alpha', '--source', source, '--json');
  assert.deepEqual(described.entries.rules, [{ file: 'AGENTS.md', source: 'common' }]);
  assert.deepEqual(described.entries.skills, [{ id: 'a', mode: 'explicit', source: 'profile' }]);
  assert.deepEqual(described.requireNativeHooks, { value: true, sources: ['common'] });
  assert.doesNotMatch(JSON.stringify(described), /PRIVATE_FIXTURE_TEXT|synthetic-auth/);
  const preview = run('preview', '--device-sync', '--source', source, '--profile', 'alpha');
  assert.equal(preview.status, 'preview');
  assert.ok(preview.added.includes('workflows/flow/WORKFLOW.md'));
  assert.equal(fs.existsSync(store), false);
  const applied = run('apply', '--source', source, '--profile', 'alpha');
  assert.deepEqual(applied, { ...preview, status: 'applied' });
  assert.equal(fs.readFileSync(path.join(current, 'skills/personal/a/guide.md'), 'utf8'), 'shared bytes');
  assert.equal(fs.existsSync(path.join(current, 'skills/third-party/b')), false);
  const first = fs.readlinkSync(current);
  assert.equal(run('apply', '--profile', 'alpha').status, 'unchanged');
  assert.equal(fs.readlinkSync(current), first);
  assert.equal(run('list', '--json').profiles[0].deployed, true);
  const unmanaged = path.join(current, 'temporary-unmanaged.md');
  fs.writeFileSync(unmanaged, 'private local content');
  assert.equal(run('list', '--json').profiles[0].deployed, true);
  assert.deepEqual(run('describe', 'alpha', '--json'), described);
  fs.unlinkSync(unmanaged);
  assert.equal(run('apply', '--profile', 'beta').status, 'applied');
  assert.equal(fs.readFileSync(path.join(current, 'mcp/inspect/config.toml'), 'utf8'), 'fixture, never executed');
  assert.equal(fs.statSync(path.join(current, 'hooks/guard/run.sh')).mode & 0o777, 0o700);
  f.nativeUnchanged();
});

test('reconcile repairs byte, missing-file and mode drift and honors selective offline removal', supported, t => {
  const f = fixture(t), { run, current, source } = f;
  run('apply', '--source', source, '--profile', 'alpha');
  run('apply', '--profile', 'beta');
  const data = path.join(current, 'instructions/alpha.md');
  const script = path.join(current, 'hooks/guard/run.sh');
  const rule = path.join(current, 'rules/AGENTS.md');
  fs.writeFileSync(data, 'personal edit in ACM inventory');
  fs.chmodSync(script, 0o000);
  fs.unlinkSync(rule);
  const preview = run('preview', '--device-sync');
  assert.deepEqual(preview.overwritten, ['hooks/guard/run.sh', 'instructions/alpha.md', 'rules/AGENTS.md']);
  assert.equal(fs.readFileSync(data, 'utf8'), 'personal edit in ACM inventory');
  assert.equal(fs.statSync(script).mode & 0o777, 0o000);
  assert.deepEqual(run('apply').overwritten, preview.overwritten);
  assert.equal(fs.readFileSync(data, 'utf8'), 'PRIVATE_FIXTURE_TEXT');
  assert.equal(fs.statSync(script).mode & 0o777, 0o700);
  f.src('skills/third-party/b/SKILL.md', 'source update deferred until apply');
  const previous = fs.readlinkSync(current);
  const remove = run('remove', 'alpha', '--dry-run');
  assert.equal(fs.readlinkSync(current), previous);
  assert.ok(remove.removed.includes('instructions/alpha.md'));
  assert.ok(!remove.removed.includes('references/shared.md'));
  assert.ok(!remove.removed.includes('rules/AGENTS.md'));
  fs.renameSync(source, source + '-offline');
  assert.deepEqual(run('remove', 'alpha'), { ...remove, status: 'removed' });
  assert.equal(fs.existsSync(data), false);
  assert.match(fs.readFileSync(path.join(current, 'skills/third-party/b/SKILL.md'), 'utf8'), /description: B/);
  fs.renameSync(source + '-offline', source);
  assert.equal(run('apply', '--profile', 'beta').status, 'applied');
  assert.equal(fs.existsSync(data), false);
  assert.equal(run('apply', '--profile', 'alpha').status, 'applied');
  assert.equal(fs.existsSync(data), true);
  fs.writeFileSync(f.alpha, '# Assets revoked\n');
  assert.ok(run('apply').removed.includes('instructions/alpha.md'));
  assert.ok(run('remove', 'beta').removed.includes('references/shared.md'));
  assert.equal(fs.readFileSync(rule, 'utf8'), 'common text');
  assert.equal(fs.existsSync(f.alpha), true);
  assert.equal(fs.existsSync(path.join(source, 'instructions/alpha.md')), true);
  fs.unlinkSync(f.alpha);
  assert.equal(f.text('list', '--names'), 'beta\ndefault\n');
  assert.deepEqual(run('list', '--json').undeclaredDeployments, ['alpha']);
  assert.deepEqual(run('apply').profiles, []);
  assert.deepEqual(run('list', '--json').undeclaredDeployments, []);
  assert.equal(f.refuse('remove').code, 'INVALID');
  f.nativeUnchanged();
});

test('failed publication leaves the active generation and native directory unchanged', supported, t => {
  const f = fixture(t), { current, store, run, source } = f;
  run('apply', '--source', source, '--profile', 'alpha');
  const generation = fs.readlinkSync(current), inventory = fs.readdirSync(store).sort();
  f.src('instructions/alpha.md', 'Revised.');
  const injection = f.put(f.root, 'rename-error.mjs', `import fs from 'node:fs';
const rename = fs.renameSync;
fs.renameSync = (a,b) => { if (b.endsWith('/device-assets/current')) throw new Error('fixture publication failure'); return rename(a,b); };
`);
  const denied = f.invoke(['apply', '--profile', 'alpha'], { NODE_OPTIONS: `--import=${pathToFileURL(injection).href}` });
  assert.equal(denied.status, 2, denied.stdout);
  assert.equal(fs.readlinkSync(current), generation);
  assert.deepEqual(fs.readdirSync(store).sort(), inventory);
  const target = path.join(current, 'instructions/alpha.md');
  assert.equal(fs.readFileSync(target, 'utf8'), 'PRIVATE_FIXTURE_TEXT');
  const extra = path.join(current, 'keep.txt');
  fs.writeFileSync(extra, 'outside ownership');
  assert.equal(f.refuse('apply', '--profile', 'alpha').code, 'DEVICE_ASSETS');
  assert.equal(f.refuse('remove', 'alpha').code, 'DEVICE_ASSETS');
  assert.equal(fs.readFileSync(extra, 'utf8'), 'outside ownership');
  fs.unlinkSync(extra);
  assert.equal(run('apply').status, 'applied');
  assert.equal(fs.readFileSync(target, 'utf8'), 'Revised.');
  f.nativeUnchanged();
});

test('legacy launch preview and old apply options cannot route into device sync', supported, t => {
  const f = fixture(t);
  const policy = path.join(f.source, 'acm/config.toml');
  assert.equal(f.run('preview', '--policy', policy, '--acm-profile', 'alpha').simulation, true);
  assert.equal(f.refuse('apply', '--policy', policy, '--device', path.join(f.root, 'absent.toml'), '--engine', 'codex').code, 'CONFIG_TOML');
  assert.notEqual(f.refuse('apply', '--source', f.source, '--engine', 'codex').code, 'DEVICE_REQUIRED');
  assert.equal(fs.existsSync(f.store), false);
  assert.equal(f.refuse('preview', '--device-sync', '--source', f.source, '--engine', 'codex').code, 'INVALID');
  assert.equal(f.refuse('apply', '--source', f.source, '--profile', 'missing').code, 'ACM_PROFILE_SOURCE');
  f.nativeUnchanged();
});
