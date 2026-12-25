import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verifiedVersions } from '../core/adapters.mjs';

test('Codex compatibility stays platform-specific and exact across Windows upgrades and rollback', () => {
  assert.deepEqual(verifiedVersions('codex', 'win32'), ['0.180.0', '0.179.0', '0.177.4']);
  assert.deepEqual(verifiedVersions('codex', 'linux'), ['0.178.0', '0.179.0', '0.180.0']);
  assert.ok(!verifiedVersions('codex', 'linux').includes('0.179.1'));
  assert.ok(!verifiedVersions('codex', 'win32').includes('0.179.1'));
});
