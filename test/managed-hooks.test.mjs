import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { hasAssemblyRequests, mergeAssemblyLayers, validateAssemblyLayer } from '../core/assembly.mjs';
import { launchNativeSession } from '../core/session-assembly.mjs';
import { createHash } from 'node:crypto';
import { prepareManagedHooks, selectManagedHooks } from '../core/managed-hooks.mjs';
import { assemblyAssets } from '../core/plan.mjs';
import { launchCodexSessionSkills } from '../core/codex-session-skills.mjs';

test('managed Hook selection is scoped by engine and replaced by an explicit environment', () => {
  const common = { version: 2, hooks: { managed: { codex: ['audit', 'guard'] } } };
  validateAssemblyLayer(common, 'common', true);
  const selected = mergeAssemblyLayers([[null, common]]);
  assert.ok(hasAssemblyRequests(selected, 'codex'));
  assert.ok(!hasAssemblyRequests(selected, 'pi'));
  const override = { hooks: { managed: { codex: [], claude: ['context'] } } };
  assert.deepEqual(mergeAssemblyLayers([[null, common], ['notebook', override]]).hooks.managed,
    { codex: [], claude: ['context'] });
  assert.throws(() => validateAssemblyLayer({ hooks: { managed: { pi: ['guard', 'guard'] } } }, 'duplicate'), /distinct Hook IDs/);
});

test('selected Pi Hooks accept stable releases in the compatible major series', { skip: process.platform !== 'linux' }, () => {
  const prepare = (ids, version) => prepareManagedHooks(ids, {
    context: { engine: 'pi' }, device: { platform: 'linux' }, ambient: {}, version,
    assets: { sourceRoot: () => undefined },
  });
  assert.equal(prepare([], () => assert.fail('Unselected Hooks must not check the Hook version.')), undefined);
  for (const version of ['1.11.0', '1.12.0', '1.12.1', '1.13.0', '1.100.0+linux']) {
    const admitted = prepare(['guard'], () => version);
    assert.equal(admitted.view.compatibleVersionRange, '>=1.11.0 <2.0.0');
    assert.equal(admitted.error, 'Managed Hooks require a device hooks asset root.');
  }
  for (const version of ['1.10.99', '1.11.0-rc.1', '1.12.0-beta.1', '2.0.0', '2.1.0', '1.011.0']) {
    const rejected = prepare(['guard'], () => version);
    assert.equal(rejected.view.status, 'blocked');
    assert.equal(rejected.view.engineVersion, version);
    assert.equal(rejected.error, 'Managed pi Hooks require stable native Pi >=1.11.0 <2.0.0.');
  }
});

test('the Codex account HOME selects Hooks independently of named envs', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-codex-accounts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const hookCodexHomes = { default: path.join(root, '.codex'), notebook: path.join(root, 'notebook') };
  for (const home of Object.values(hookCodexHomes)) fs.mkdirSync(home);
  const common = { version: 2, hooks: { codex_accounts: { default: [], notebook: ['tool-policy'] } } };
  validateAssemblyLayer(common, 'common', true);
  const { hooks } = mergeAssemblyLayers([[null, common], ['notebook', { skills: { visible: ['guide'] } }]]);
  assert.deepEqual(selectManagedHooks(hooks, 'codex', { hookCodexHomes }, { HOME: root }), { ids: [], account: 'default' });
  assert.deepEqual(selectManagedHooks(hooks, 'codex', { hookCodexHomes }, { HOME: root, CODEX_HOME: hookCodexHomes.notebook }),
    { ids: ['tool-policy'], account: 'notebook' });
  assert.throws(() => validateAssemblyLayer({ hooks: common.hooks }, 'named'), /codex_accounts/);
  assert.throws(() => mergeAssemblyLayers([[null, common], ['notebook', { hooks: { managed: { codex: ['tool-policy'] } } }]]), /never both/);
});

test('private device accounts select only the effective engine home', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-local-hook-accounts-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const notebook = path.join(home, 'notebook'), claude = path.join(home, '.claude');
  fs.mkdirSync(notebook);
  fs.mkdirSync(claude);
  const device = { managedHookAccounts: {
    codex: { notebook: { home: notebook, ids: ['notebook-policy'] } },
    claude: { local: { home: claude, ids: ['claude-policy'] } },
  } };
  assert.deepEqual(selectManagedHooks({}, 'codex', device, { HOME: home }).ids, []);
  assert.deepEqual(selectManagedHooks({}, 'codex', device, { HOME: home, CODEX_HOME: notebook }).ids, ['notebook-policy']);
  assert.deepEqual(selectManagedHooks({}, 'claude', device, { HOME: home }).ids, ['claude-policy']);
  assert.deepEqual(selectManagedHooks({}, 'claude', device, { HOME: home, CLAUDE_CONFIG_DIR: notebook }).ids, []);
  assert.equal(selectManagedHooks({}, 'pi', device, { HOME: home }).ids, undefined);
  assert.throws(() => selectManagedHooks({ managed: { claude: ['other'] } }, 'claude', device, { HOME: home }), /either device accounts/);
});

test('relocated Hooks reject original native duplicates and recheck the runtime link', { skip: process.platform !== 'linux' }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-hook-relocation-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const folder of ['managed', '.claude', 'source', 'runtime', 'work']) fs.mkdirSync(path.join(root, folder), { mode: 0o700 });
  const digest = bytes => createHash('sha256').update(bytes).digest('hex');
  const source = path.join(root, 'source/check.py');
  const entry = path.join(root, 'runtime/check.py');
  fs.writeFileSync(source, 'pass\n', { mode: 0o600 });
  fs.symlinkSync('../source/check.py', entry);
  const original = { type: 'command', command: 'python3 /old/check.py' };
  const command = { type: 'command', command: '/usr/bin/python3', args: [entry] };
  const manifest = Buffer.from(JSON.stringify({
    version: 1, files: { 'source/check.py': digest('pass\n') },
    assetLinks: { 'runtime/check.py': 'source/check.py' }, absentFiles: ['source/optional.toml'],
    groups: { PreToolUse: [{ id: 'guard', matcher: 'Bash', hooks: [command], replaces: [{ command: original.command }] }] },
  }));
  fs.writeFileSync(path.join(root, 'managed/claude.json'), manifest, { mode: 0o600 });
  const config = path.join(root, '.claude/settings.json');
  const device = { platform: 'linux', roots: { 'managed-hooks': root }, hookApprovals: { claude: digest(manifest) } };
  const preflight = () => prepareManagedHooks(['guard'], { context: { engine: 'claude', workspace: path.join(root, 'work') },
    ambient: { HOME: root }, device, assets: assemblyAssets(device), version: () => '2.1.358' });
  fs.writeFileSync(config, JSON.stringify({ hooks: { PreToolUse: [{ hooks: [original] }] } }));
  assert.match(preflight().error, /original managed PreToolUse command/);
  fs.writeFileSync(config, '{}');
  const ready = preflight();
  assert.equal(ready.view.status, 'ready');
  assert.deepEqual(ready.settings.PreToolUse, [{ matcher: 'Bash', hooks: [command] }]);
  fs.writeFileSync(path.join(root, 'source/optional.toml'), '');
  assert.throws(() => ready.verify(), /Unexpected managed Hook asset/);
  fs.unlinkSync(path.join(root, 'source/optional.toml'));
  fs.unlinkSync(entry);
  fs.symlinkSync('../source', entry);
  assert.throws(() => ready.verify(), /asset link changed/);
});

test('native temporary settings failure blocks the managed launch and preserves advisory fallback', async t => {
  const plan = { additions: [], filters: [{}], bindings: { servers: [], manualSkills: [] }, documents: {} };
  const argv = ['--print', 'fixture'];
  const ambient = { HOME: '/fixture' };
  const launch = t.mock.fn((args, env) => ({ args, env }));
  t.mock.method(fs, 'mkdtempSync', () => { throw new Error('Synthetic staging failure'); });
  assert.deepEqual(await launchNativeSession(plan, 'claude', argv, ambient, launch), { args: argv, env: ambient });
  const managed = { ...plan, managedHooks: { settings: { SessionStart: [] } } };
  await assert.rejects(launchNativeSession(managed, 'claude', argv, ambient, launch), { code: 'MANAGED_HOOKS' });
  assert.equal(launch.mock.callCount(), 1);
});

test('parallel native sessions keep only their own generated resources through a failed switch', async () => {
  const original = ['--print', 'fixture'];
  const ambient = { HOME: '/fixture', CLAUDE_CODE_PLUGIN_DIRS: '/fixture/native-plugin' };
  const makePlan = name => ({ additions: [], filters: [], claudeOverrides: {},
    bindings: { servers: [{ id: name, command: '/usr/bin/true' }], manualSkills: [] },
    documents: { instructions: { body: name } },
    managedHooks: { settings: { SessionStart: [{ hooks: [{ type: 'command', command: name }] }] } } });
  const empty = { additions: [], filters: [], bindings: { servers: [], manualSkills: [] }, documents: {} };
  const read = argv => {
    const file = flag => argv[argv.indexOf(flag) + 1];
    const settings = file('--settings'), guidance = file('--append-system-prompt-file'), mcp = file('--mcp-config');
    return { dir: path.dirname(settings), hook: JSON.parse(fs.readFileSync(settings)).hooks.SessionStart[0].hooks[0].command,
      guide: fs.readFileSync(guidance, 'utf8'), servers: Object.keys(JSON.parse(fs.readFileSync(mcp)).mcpServers) };
  };
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const first = launchNativeSession(makePlan('first'), 'claude', original, ambient, async (argv, env) => {
    started.resolve(read(argv));
    await release.promise;
    assert.equal(read(argv).hook, 'first');
    assert.deepEqual(env, ambient);
  });
  const live = await started.promise;
  let failedDir;
  try {
    assert.equal(live.hook, 'first');
    assert.deepEqual(live.servers, ['first']);
    await assert.rejects(launchNativeSession(makePlan('second'), 'claude', original, ambient, argv => {
      const candidate = read(argv);
      failedDir = candidate.dir;
      assert.notEqual(candidate.dir, live.dir);
      assert.equal(candidate.hook, 'second');
      assert.match(candidate.guide, /second/);
      assert.deepEqual(candidate.servers, ['second']);
      throw new Error('Synthetic process startup failure');
    }), /Synthetic process startup failure/);
    assert.ok(!fs.existsSync(failedDir));
    assert.ok(fs.existsSync(live.dir));
    await launchNativeSession(empty, 'claude', original, ambient, (argv, env) => {
      assert.deepEqual(argv, original);
      assert.equal(env, ambient);
    });
    await launchNativeSession(makePlan('first'), 'claude', original, ambient, argv => {
      const rebuilt = read(argv);
      assert.notEqual(rebuilt.dir, live.dir);
      assert.deepEqual({ ...rebuilt, dir: live.dir }, live);
    });
    assert.ok(fs.existsSync(live.dir));
  } finally {
    release.resolve();
    await first;
  }
  assert.ok(!fs.existsSync(live.dir));
});

test('Codex rechecks selected Hooks after skill staging and before opening App-server', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-prelaunch-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  t.mock.method(os, 'tmpdir', () => root);
  const source = path.join(root, 'SKILL.md');
  fs.writeFileSync(source, 'Synthetic Skill.\n');
  const native = { args: [], skillAdditions: [{ id: 'fixture', file: source, mode: 'visible' }] };
  const launch = t.mock.fn();
  const verify = t.mock.fn(() => {
    const [stage] = fs.readdirSync(root).filter(name => name.startsWith('acm-cdx-'));
    assert.equal(fs.readFileSync(path.join(root, stage, 'skills/fixture/SKILL.md'), 'utf8'), 'Synthetic Skill.\n');
    throw new Error('Synthetic managed Hook drift');
  });
  await assert.rejects(launchCodexSessionSkills({ file: process.execPath, prefix: [] }, native,
    ['app-server'], ['app-server'], { cwd: root }, launch, () => {}, verify), /Synthetic managed Hook drift/);
  assert.equal(verify.mock.callCount(), 1);
  assert.equal(launch.mock.callCount(), 0);
  assert.deepEqual(fs.readdirSync(root), ['SKILL.md']);
});
