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
