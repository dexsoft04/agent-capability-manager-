// Read-only cross-check: real installed skills/config metadata; never start an engine.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readConfig } from '../core/config.mjs';
import { hash, normalizedInstruction, prepare } from '../core/plan.mjs';

const [vault, suppliedCwd, ...extra] = process.argv.slice(2);
assert.ok(vault && path.isAbsolute(vault) && process.env.HOME && (!suppliedCwd || path.isAbsolute(suppliedCwd)) && !extra.length,
  'Usage: node scripts/native-metadata.mjs /absolute/vault/07_AI-Assets [/absolute/microbeam-worktree]');
const home = fs.realpathSync(process.env.HOME);
const assets = fileURLToPath(new URL('../examples/assets', import.meta.url));
const policyFile = suppliedCwd ? 'microbeam-native.policy.json' : 'note-gen-pilot.policy.json';
const policy = readConfig(new URL(`../examples/${policyFile}`, import.meta.url), 'policy');
const tmp = suppliedCwd ? null : fs.mkdtempSync('/tmp/acm-native-metadata-');
const dot = (relative) => path.join(home, relative);
try {
  const device = { version: 1, platform: process.platform, roots: { vault, acm: assets }, workspaces: {}, native: {}, instructionApprovals: {} };
  // Only the repository's synthetic instructions are used here. Never auto-approve a vault fragment.
  for (const [id, { source }] of Object.entries(policy.instructions ?? {})) {
    device.instructionApprovals[id] = hash(normalizedInstruction(fs.readFileSync(path.join(assets, source.path))));
  }
  for (const project of Object.keys(policy.projects)) {
    const workspace = suppliedCwd ? fs.realpathSync(suppliedCwd) : fs.mkdtempSync(path.join(tmp, `${project}-`));
    device.workspaces[project] = [workspace];
    const root = dot(project === 'notebook' ? '.codex-profiles/notebook' : '.codex');
    device.native[project] = { codex: { root }, pi: { root: dot('.pi/agent') } };
  }
  const variants = suppliedCwd ? [['codex', 'mcbeam', 'developer', 'microbeam'], ['codex', 'mcbeam', 'reviewer', 'microbeam'], ['pi', 'mcbeam', 'reviewer']] :
    [['codex', 'devops', 'developer'], ['codex', 'notebook', 'reviewer'], ['codex', 'mcbeam', 'developer'],
      ['codex', 'mcbeam', 'reviewer'], ['codex', 'mcbeam', 'reviewer', 'microbeam'], ['pi', 'mcbeam', 'reviewer']];
  for (const [engine, project, role, profile] of variants) {
    if (profile) device.native[project][engine].profile = profile;
    const { view } = prepare(policy, device, { engine, project, role, bot: 'terminal', workspace: device.workspaces[project][0] }, { ambient: { HOME: home } });
    const { status, retainedRules, matches, inventory, developerInstructions, reuse } = view.native;
    console.log(JSON.stringify({ engine, project, role, profile: profile ?? null, status, retainedRules, matches, inventory, developerInstructions, reuse,
      issues: view.issues, evidence: suppliedCwd ? 'read-only metadata at supplied workspace; no engine launch' : 'read-only metadata, synthetic workspace; no engine launch' }));
  }
} finally { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); }