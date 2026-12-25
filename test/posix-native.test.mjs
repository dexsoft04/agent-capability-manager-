import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { encodeToml, readUserConfig } from '../core/config.mjs';
import { verifiedVersions } from '../core/adapters.mjs';
import { mac, posixHost, swapMacRelease } from '../core/host.mjs';

test('macOS swaps existing directories only and leaves an unsupported target alone', { skip: !mac }, t => {
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'acm-swap-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const stage = path.join(tmp, 'new release'), current = path.join(tmp, 'current');
  fs.mkdirSync(current);
  fs.writeFileSync(path.join(current, 'marker'), 'old');
  assert.notEqual(swapMacRelease(stage, current).status, 0);
  assert.equal(fs.readFileSync(path.join(current, 'marker'), 'utf8'), 'old');
  fs.mkdirSync(stage);
  fs.writeFileSync(path.join(stage, 'marker'), 'new');
  assert.equal(swapMacRelease(stage, current).status, 0);
  assert.equal(fs.readFileSync(path.join(current, 'marker'), 'utf8'), 'new');
  assert.equal(fs.readFileSync(path.join(stage, 'marker'), 'utf8'), 'old');
});

test('local assets, explicit skill, native Codex and stable links across updates', {
  skip: !posixHost || process.env.ACM_TEST_CODEX !== '1', timeout: 90000
}, t => {
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'acm native-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const home = path.join(tmp, 'home'), cwd = path.join(tmp, 'project'), src = path.join(tmp, 'assets');
  for (const dir of [home, cwd, src]) fs.mkdirSync(dir, { mode: 0o700 });
  const env = { HOME: home, CODEX_HOME: path.join(home, '.codex'), PATH: process.env.PATH, TMPDIR: tmp,
    OPENAI_BASE_URL: 'http://127.0.0.1:1/v1', DISABLE_TELEMETRY: '1' };
  const write = (name, data) => {
    const file = path.join(tmp, name);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, data, { mode: 0o600 });
  };
  write('home/.codex/config.toml', 'approval_policy="on-request"\n');
  write('home/.codex/local.config.toml', 'model_reasoning_effort="medium"\n');
  write('assets/acm/config.toml', 'version=2\n[skills]\ndisabled=["manual-example"]\n');
  write('assets/acm/profiles/demo.toml', '[skills]\nexplicit=["manual-example"]\n');
  const skill = 'skills/third-party/manual-example/SKILL.md';
  const original = '---\nname: manual-example\ndescription: A local fixture.\ndisable-model-invocation: true\n---\nFirst edition.\n';
  write('assets/' + skill, original);
  write('assets/skills/third-party/manual-example/agents/openai.yaml', 'policy:\n  allow_implicit_invocation: false\n');
  const call = (bin, ...args) => {
    const r = spawnSync(bin, args, { env, cwd, encoding: 'utf8', timeout: 20000 });
    assert.equal(r.status, 0, r.stderr || String(r.error));
    return r.stdout.trim();
  };
  const installed = JSON.parse(call(process.execPath, fileURLToPath(new URL('../bin/acm.mjs', import.meta.url)),
    'install', '--source', src));
  const cli = path.join(home, '.local/bin/acm');
  const run = (...args) => JSON.parse(call(cli, ...args));
  const device = readUserConfig(installed.deviceFile, 'device');
  assert.equal(device.platform, process.platform);
  fs.writeFileSync(installed.deviceFile, encodeToml({ ...device, allowedWorkspaces: [cwd], acmProfiles: { demo: [cwd] } }));
  const entry = run('link-skill', '--kind', 'third-party', '--id', 'manual-example').entry;
  for (const name of [undefined, 'demo']) {
    const view = run('preview', '--json', '--device', installed.deviceFile, '--engine', 'codex', '--workspace', cwd,
      ...(name ? ['--acm-profile', name] : []));
    assert.deepEqual(view.issues, []);
    assert.equal(view.native.selection.skills[0].status, name ? 'native-skill-matched' : 'session-disabled');
    const result = call(cli, ...(name ? ['--profile', name] : []), '--', 'codex', ...(name ? ['-p', 'local'] : []), '--version');
    assert.ok(verifiedVersions('codex').some(version => result === 'codex-cli ' + version), result);
  }
  write('assets/' + skill, original + 'Second edition.\n');
  const updated = run('update');
  assert.equal(updated.status, 'updated');
  assert.match(fs.readFileSync(path.join(entry, 'SKILL.md'), 'utf8'), /Second edition/);
  assert.equal(run('update', '--source', path.join(updated.backup, '07_AI-Assets'), '--expect', installed.sha256).status, 'updated');
  assert.equal(fs.readFileSync(path.join(entry, 'SKILL.md'), 'utf8'), original);
});
