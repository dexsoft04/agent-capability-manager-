import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateWin32Catalog } from '../core/codex-win32-catalog.mjs';

test('Codex Win32 catalog verifies native Hook identity and Skill source and visibility', () => {
  const source = 'C:\\Users\\fixture\\.codex\\hooks.json';
  const nativePath = 'C:\\Users\\fixture\\.agents\\skills\\sample\\SKILL.md';
  const selection = {
    hooks: { bindings: [{ source, event: 'SessionStart', group: 0, index: 1 }] },
    skills: [{ id: 'sample', mode: 'visible', nativePath }],
  };
  const hooks = { errors: [], warnings: [], hooks: [{ key: `${source}:session_start:0:1`, enabled: true, trustStatus: 'trusted' }] };
  const skills = { errors: [], skills: [{ name: 'sample', scope: 'user', enabled: true, path: nativePath }] };
  const validate = (h = hooks, s = skills) => validateWin32Catalog(selection, h, s, file => file);
  assert.deepEqual(validate(), { hooks: 1, hookWarnings: 0, requestedSkills: 1 });
  assert.throws(() => validate({ ...hooks, hooks: [{ ...hooks.hooks[0], trustStatus: 'untrusted' }] }), /trust/);
  assert.throws(() => validate({ ...hooks, hooks: [{ ...hooks.hooks[0], key: `${source}:session_start:0:2` }] }), /registration/);
  assert.throws(() => validate(hooks, { ...skills, skills: [{ ...skills.skills[0], enabled: false }] }), /visibility/);
  assert.throws(() => validate(hooks, { ...skills, skills: [{ ...skills.skills[0], path: 'D:\\alternate\\SKILL.md' }] }), /source/);
});
