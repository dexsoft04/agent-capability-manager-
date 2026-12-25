import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { encodeToml } from '../core/config.mjs';

const entry = name => fileURLToPath(new URL(`../${name}`, import.meta.url));
const sha256 = data => createHash('sha256').update(data).digest('hex');
const hookTrust = (event, command) => 'sha256:' + sha256(JSON.stringify({
  event_name: event, hooks: [{ async: false, command, timeout: 600, type: 'command' }],
}));
const ok = out => { assert.equal(out.status, 0, out.stderr || out.stdout); return JSON.parse(out.stdout); };
const linux = { skip: process.platform !== 'linux' };

test('stage a sanitized export, rehearse six native-argument selections and restore the original fixture', linux, async t => {
  const temp = fs.mkdtempSync('/tmp/acm-rehearsal-test-');
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const abs = name => path.join(temp, name);
  const put = (name, contents) => {
    const file = abs(name);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, contents, { mode: 0o600 });
    return file;
  };
  const config = abs('native/config.toml'), json = abs('native/hooks.json'), named = abs('native/business.config.toml');
  const script = put('hook-sources/audit.py', '# Synthetic audit only.\n');
  const guard = put('hook-sources/guard.py', '# Synthetic gate only.\n');
  const command = `/usr/bin/python3 -I ${script}`, mandatory = `/usr/bin/python3 -I ${guard}`;
  const hooks = { SessionStart: [
    { hooks: [{ type: 'command', command }] }, { hooks: [{ type: 'command', command: mandatory }] },
  ] };
  const retired = `${json}:session_start:0:0`, kept = `${json}:session_start:1:0`;
  const original = {
    approval_policy: 'on-request', sandbox_mode: 'read-only', features: { hooks: true, memories: true },
    mcp_servers: { fixture: { command: '/usr/bin/true', enabled_tools: ['read'] },
      keep: { command: '/usr/bin/true', required: true }, device: { command: 'npx' } },
    hooks: { state: { [retired]: { trusted_hash: hookTrust('session_start', command) }, [kept]: { trusted_hash: hookTrust('session_start', mandatory) } } },
  };
  const nativeNamed = { model: 'fixture-native-model', developer_instructions: 'Synthetic branch guidance.\r\n' };
  const role = { name: 'migrated_agent', description: 'Synthetic role.', developer_instructions: 'Synthetic role text.' };
  put('native/config.toml', encodeToml(original));
  put('native/hooks.json', JSON.stringify({ hooks }));
  put('native/business.config.toml', encodeToml(nativeNamed));
  const oldRole = put('native/agents/migrated.toml', encodeToml(role));
  const originals = new Map([config, json, named, oldRole].map(file => [file, fs.readFileSync(file)]));
  const assertOriginals = () => { for (const [file, bytes] of originals) assert.deepEqual(fs.readFileSync(file), bytes); };
  const decision = put('decision.json', JSON.stringify({ version: 1, nativeProfiles: ['business'], instructions: ['business'],
    mcp: ['fixture'], hooks: ['audit'], protectedHooks: ['guard'], subagents: ['migrated_agent'] }));
  const stage = input => spawnSync(process.execPath, [entry('scripts/stage-codex-native-migration.mjs'), abs('native'), input], { encoding: 'utf8', timeout: 8000 });
  const bundle = ok(stage(decision));
  t.after(() => fs.rmSync(bundle.directory, { recursive: true, force: true }));
  assertOriginals();
  assert.equal(bundle.stagedOnly, true);
  assert.deepEqual(bundle.actions.map(row => row.op), ['remove-mcp', 'retire-agent-file', 'vacate-hook-slot', 'remove-developer-instructions']);
  assert.ok(bundle.inventory.some(row => row.id === 'device' && row.status === 'retain-native'));
  assert.ok(bundle.inventory.some(row => row.id === 'guard' && row.reason === 'protected'));
  assert.ok(bundle.inventory.some(row => row.id === 'keep' && row.reason === 'required'));
  assert.equal(fs.readFileSync(path.join(bundle.directory, 'instructions/business.md'), 'utf8'), nativeNamed.developer_instructions);
  assert.ok(!JSON.stringify(bundle).includes(original.hooks.state[retired].trusted_hash));
  const refused = stage(put('unsafe.json', JSON.stringify({ version: 1, mcp: ['fixture', 'device'] })));
  assert.equal(refused.status, 2);
  assert.equal(refused.stdout, '');
  assertOriginals();

  // Exercise the generated edits only in the synthetic fixture at the same paths.
  const migrated = structuredClone(original);
  const migratedNamed = structuredClone(nativeNamed), migratedHooks = structuredClone(hooks);
  const configs = { 'config.toml': migrated, 'business.config.toml': migratedNamed };
  for (const action of bundle.actions) {
    assert.equal(sha256(originals.get(abs(`native/${action.file}`))), bundle.inputs[action.file]);
    switch (action.op) {
      case 'remove-mcp': delete configs[action.file].mcp_servers[action.id]; break;
      case 'remove-developer-instructions': delete configs[action.file].developer_instructions; break;
      case 'retire-agent-file': fs.unlinkSync(abs(`native/${action.file}`)); break;
      case 'vacate-hook-slot':
        assert.equal(migratedHooks[action.event][action.group].hooks.length, 1);
        migratedHooks[action.event][action.group].hooks = [];
        assert.equal(json + action.trustKeySuffix, retired);
        delete migrated.hooks.state[json + action.trustKeySuffix];
        break;
      default: assert.fail('Unsupported rehearsal edit');
    }
  }
  assert.deepEqual(migrated.hooks.state, { [kept]: original.hooks.state[kept] });
  put('native/config.toml', encodeToml(migrated));
  put('native/hooks.json', JSON.stringify({ hooks: migratedHooks }));
  put('native/business.config.toml', encodeToml(migratedNamed));

  const workspace = abs('work'), home = abs('home');
  fs.mkdirSync(workspace);
  fs.mkdirSync(home);
  const stub = put('stub.mjs', `import fs from 'node:fs';
    if (process.argv[2] === '--version') console.log('codex-cli 0.178.0');
    else {
      await new Promise(resolve => setTimeout(resolve, 55));
      console.log(JSON.stringify({ argv: process.argv.slice(2), root: process.env.CODEX_HOME,
        home: process.env.HOME, native: fs.readFileSync(${JSON.stringify(config)}, 'utf8') }));
      if (process.argv.includes('fixture-engine-failure')) process.exitCode = 7;
    }`);
  const baseline = put('acm/config.toml', encodeToml({ version: 2, hooks: { require_native: true },
    mcp: { enabled: ['fixture'] }, subagents: { enabled: ['migrated_agent'] } }));
  const optIn = { hooks: { enabled: ['audit'] } };
  const profiles = {
    demodev: optIn, demogame: { ...optIn, instructions: { file: 'business.md' } },
    demoservice: {}, demoweb: optIn, demonotes: { hooks: { disabled: ['audit'] }, subagents: { disabled: ['migrated_agent'] } },
  };
  for (const [id, value] of Object.entries(profiles)) put(`acm/profiles/${id}.toml`, encodeToml(value));
  const device = put('acm/device.toml', encodeToml({ version: 1, platform: 'linux', allowedWorkspaces: [workspace],
    acmProfiles: Object.fromEntries(Object.keys(profiles).map(id => [id, [workspace]])),
    roots: Object.fromEntries(['mcp', 'subagents', 'hooks', 'instructions'].map(kind => [kind, path.join(bundle.directory, kind)])),
    instructionApprovals: { 'business.md': sha256(nativeNamed.developer_instructions) },
    engines: { codex: { executable: process.execPath, nodeEntry: stub } } }));
  const env = { HOME: home, CODEX_HOME: abs('native'), TMPDIR: temp, PATH: process.env.PATH };
  const args = ['--policy', baseline, '--device', device];
  const options = { cwd: workspace, env, encoding: 'utf8', timeout: 8000 };
  const acm = (...argv) => spawnSync(process.execPath, [entry('bin/acm.mjs'), ...argv], options);
  const review = acm('preview', '--json', ...args, '--engine', 'codex', '--acm-profile', 'demodev');
  assert.equal(review.status, 2);
  assert.deepEqual(JSON.parse(review.stdout).native.selection.hooks.nativeReview,
    [{ event: 'SessionStart', group: 0, index: 0, status: 'native-review-required' }]);
  assert.doesNotMatch(review.stdout, /audit\.py|trusted_hash/);
  const rejectRun = acm(...args, '--profile', 'demodev', '--', 'codex');
  assert.equal(rejectRun.status, 2);
  assert.equal(rejectRun.stdout, '');

  // Emulate an already reviewed synthetic session registration in the unit test.
  // The migration stage never produces or copies this key.
  migrated.hooks.state['/<session-flags>/config.toml:session_start:0:0'] = { trusted_hash: hookTrust('session_start', command) };
  const after = encodeToml(migrated);
  put('native/config.toml', after);
  const launch = id => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry('bin/acm.mjs'), ...args,
      ...(id ? ['--profile', id] : []), '--', 'codex', '-p', 'business'], options);
    let stdout = '', stderr = '';
    child.stdout.on('data', data => { stdout += data; });
    child.stderr.on('data', data => { stderr += data; });
    child.on('error', reject);
    child.on('close', status => resolve(ok({ status, stdout, stderr })));
  });
  const names = [null, ...Object.keys(profiles)];
  for (const [index, observed] of (await Promise.all(names.map(launch))).entries()) {
    const name = names[index];
    assert.ok(observed.argv.includes('business'));
    assert.equal(observed.argv.some(arg => arg.startsWith('hooks.SessionStart=')), ['demodev', 'demogame', 'demoweb'].includes(name));
    assert.equal(observed.argv.some(arg => arg.startsWith('agents.migrated_agent.config_file=')), name !== 'demonotes');
    assert.equal(observed.argv.some(arg => arg.startsWith('developer_instructions=')), name === 'demogame');
    assert.ok(observed.argv.some(arg => arg.startsWith('mcp_servers.fixture=')));
    assert.equal(observed.native, after);
    assert.equal(observed.root, abs('native'));
    assert.equal(observed.home, home);
  }
  assert.equal(acm(...args, '--profile', 'demonotes', '--', 'codex', 'fixture-engine-failure').status, 7);
  const bare = ok(spawnSync(process.execPath, [stub, '-p', 'business'], options));
  assert.equal(bare.native, after);
  assert.deepEqual(bare.argv, ['-p', 'business']);
  assert.ok(!fs.existsSync(oldRole));
  const sessionRoot = fs.readdirSync(temp).find(name => name.startsWith('acm-sessions-v1-'));
  assert.deepEqual(fs.readdirSync(abs(sessionRoot)), []);

  for (const [file, bytes] of originals) fs.writeFileSync(file, bytes);
  assertOriginals();
});
