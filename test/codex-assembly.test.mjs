import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { encodeToml, loadPolicy, readUserConfig, resolveSelection } from '../core/config.mjs';
import { assembleCodex } from '../core/codex-assembly.mjs';
import { prepare } from '../core/plan.mjs';
import { SessionStore } from '../core/store.mjs';

test('native Codex declarations compose by content and keep authorization external', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-assembly-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'config.toml');
  const profiles = path.join(root, 'profiles');
  const workspace = path.join(root, 'work');
  fs.mkdirSync(profiles);
  fs.mkdirSync(workspace);
  const digest = '1'.repeat(64);
  const skill = '/fixture/user/example/SKILL.md';
  const alias = '/fixture/catalog/example/SKILL.md';
  const shared = {
    instructions: { common: 'Common\n' },
    settings: { features: { hooks: true, memories: true } },
    skills: { example: { path: skill, mode: 'inherit', sha256: digest } },
    participants: {}, nativeRefs: { userGuide: 'AGENTS.md' }, dependencies: {},
    mcp: { fixture: { command: 'never-run', args: [], environmentRefs: { TOOL: 'config.toml#mcp_servers.fixture.env.TOOL' } } },
  };
  fs.writeFileSync(file, encodeToml({ version: 1, engines: ['codex'], codex: shared }));
  const delta = {
    instructions: { user: 'User\n', developer: 'Platform' },
    skills: { example: { mode: 'disabled', disabledPaths: [skill, alias] } },
    participants: { helper: { name: 'helper', source: 'agents/helper.toml', developer_instructions: 'Helper' } },
    hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'never-run' }] }] },
    hookSource: 'hooks.json',
    workflows: { review: { activation: 'explicit', entrypoints: ['shared/guide.md'], participants: ['helper'],
      dependencies: { 'shared/guide.md': digest } } },
  };
  const write = (id, codex) => fs.writeFileSync(path.join(profiles, id + '.toml'), encodeToml({ codex }));
  write('original', delta);
  write('visible', { skills: { example: { mode: 'visible' } } });
  fs.copyFileSync(path.join(profiles, 'original.toml'), path.join(profiles, 'copy.toml'));
  const select = profile => resolveSelection(loadPolicy(file, { profile, allProfiles: false }).policy, undefined, { acmProfile: profile }).codex;
  assert.deepEqual(select(undefined), shared);
  const selected = select('copy');
  const registry = loadPolicy(file, { allProfiles: true }).policy;
  assert.deepEqual(resolveSelection(registry, undefined, { acmProfile: 'copy' }).codex, selected);
  assert.deepEqual(selected, select('original'));
  const { documents, summary } = assembleCodex(selected);
  assert.equal(documents.get('AGENTS.md'), 'Common\nUser\n');
  assert.deepEqual(JSON.parse(documents.get('hooks.json')).hooks, delta.hooks);
  assert.equal(summary.bindings.fixture.TOOL, shared.mcp.fixture.environmentRefs.TOOL);
  const nativeFile = path.join(root, 'rendered.toml');
  fs.writeFileSync(nativeFile, documents.get('config.toml'));
  const config = readUserConfig(nativeFile, 'fixture');
  assert.equal(config.developer_instructions, 'Platform');
  assert.deepEqual(config.skills.config, [skill, alias].map(path => ({ path, enabled: false })));
  assert.deepEqual(config.features, shared.settings.features);
  assert.equal(config.mcp_servers.fixture.environmentRefs, undefined);
  assert.match(documents.get('agents/helper.toml'), /developer_instructions = "Helper"/);
  write('inline', { ...delta, hookSource: 'config.toml' });
  const inline = assembleCodex(select('inline'));
  assert.equal(inline.documents.has('hooks.json'), false);
  fs.writeFileSync(nativeFile, inline.documents.get('config.toml'));
  assert.deepEqual(readUserConfig(nativeFile, 'fixture').hooks, delta.hooks);
  const { policy } = loadPolicy(file, { profile: 'copy' });
  const device = { version: 1, platform: process.platform, allowedWorkspaces: [workspace] };
  const plan = prepare(policy, device, { engine: 'codex', acmProfile: 'copy', workspace }, { ambient: { HOME: root } });
  assert.equal(plan.view.codexAssembly.status, 'preview-only');
  assert.throws(() => new SessionStore(root).apply(plan), { code: 'PLAN_BLOCKED' });
  delta.workflows.review.participants = ['missing'];
  write('broken', delta);
  assert.throws(() => select('broken'), /workflow participant/);
  assert.deepEqual(select('copy'), selected);
});
