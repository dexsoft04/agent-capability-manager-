import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { hasAssemblyRequests, mergeAssemblyLayers, validateAssemblyLayer } from '../core/assembly.mjs';
import { launchNativeSession } from '../core/session-assembly.mjs';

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
