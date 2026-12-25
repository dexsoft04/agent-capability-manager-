import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { encodeToml, loadPolicy } from '../core/config.mjs';
import { probeVersion } from '../core/adapters.mjs';
import { hash, prepare } from '../core/plan.mjs';
import { nativeLaunchArgs } from '../core/native.mjs';
import { SessionStore } from '../core/store.mjs';

// Recreate the committed inventories using generated skills (no original text/settings).
// Compare native config semantics, not user acceptance; every migration plan stays blocked.
const { policy } = loadPolicy(fileURLToPath(new URL('../policies/codex-entry-parity/config.toml', import.meta.url)), { allProfiles: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-codex-ordinary-'));
const fence = ['-qq', '-f', '-o', '/dev/null', '-e', 'inject=connect,sendto,sendmsg,sendmmsg,io_uring_setup:error=EPERM'];
try {
  assert.ok(!fs.existsSync('/etc/codex'), 'No machine config overlay permitted in fixture');
  const [engineering, demonotes] = [policy.codexContracts.engineering, policy.codexContracts.demonotes];
  const home = path.join(tmp, 'home'), ordinary = path.join(home, '.codex'), legacy = path.join(tmp, 'legacy-demonotes');
  const skills = path.join(home, '.agents/skills'), workspace = path.join(tmp, 'work');
  const put = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, text, { mode: 0o600 });
  };
  const ids = c => [...c.visible, ...c.explicit, ...c.disabled].sort();
  assert.deepEqual(ids(engineering), ids(demonotes));
  assert.deepEqual(engineering.explicit, demonotes.explicit);
  for (const id of ids(engineering)) put(path.join(skills, id, 'SKILL.md'), `---\nname: ${id}\ndescription: Synthetic catalog fixture.\n---\n`);
  for (const id of engineering.explicit) put(path.join(skills, id, 'agents/openai.yaml'), 'policy:\n  allow_implicit_invocation: false\n');
  const skillRows = (ids, disabled) => ({ config: ids.map(id => ({ path: path.join(skills, id, 'SKILL.md'), enabled: !disabled.includes(id) })) });
  const from = new Set(engineering.disabled), to = new Set(demonotes.disabled);
  const changed = ids(engineering).filter(id => from.has(id) !== to.has(id));
  fs.mkdirSync(workspace);
  put(path.join(ordinary, 'AGENTS.md'), 'ENGINEERING_FIXTURE\n');
  put(path.join(legacy, 'AGENTS.md'), 'DEMONOTES_FIXTURE\n');
  const config = { model: 'gpt-5.6-sol', features: { hooks: true, multi_agent: true, code_mode: true } };
  put(path.join(ordinary, 'config.toml'), encodeToml({ ...config, skills: skillRows(engineering.disabled, engineering.disabled) }));
  put(path.join(legacy, 'config.toml'), encodeToml({ ...config, skills: skillRows(demonotes.disabled, demonotes.disabled),
    hooks: { SessionStart: [{ hooks: [{ type: 'command', command: '/bin/echo DEMONOTES_FIXTURE' }] }] } }));
  // The overlay is generated only in this fixture. It deliberately uses native `-p`,
  // not an ACM profile's path toggle (which cannot re-enable a native-disabled skill).
  put(path.join(ordinary, 'demonotes-fixture.config.toml'), encodeToml({ skills: skillRows(changed, demonotes.disabled),
    hooks: { SessionStart: [{ hooks: [{ type: 'command', command: '/bin/echo DEMONOTES_FIXTURE' }] }] } }));
  put(path.join(ordinary, 'hooks.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: '/bin/echo ENGINEERING_FIXTURE' }] }] } }));
  put(path.join(ordinary, 'agents/engineering.toml'), 'name="engineering"\ndescription="Engineering participant fixture"\ndeveloper_instructions="Synthetic engineer."\n');
  put(path.join(legacy, 'agents/demonotes.toml'), 'name="demonotes"\ndescription="demonotes participant fixture"\ndeveloper_instructions="Synthetic demonotes participant."\n');
  const environment = root => ({ HOME: home, CODEX_HOME: root, PATH: process.env.PATH, TMPDIR: tmp, DISABLE_TELEMETRY: '1',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });
  const device = { version: 1, platform: 'linux', roots: { 'skill-catalog': skills }, workspaces: { demonotes: [workspace] },
    acmProfiles: { demonotes: [workspace] } };
  const spec = probeVersion(device, 'codex', { ambient: environment(ordinary), temp: tmp });
  assert.equal(spec.version, '0.178.0');
  const env = environment(ordinary);
  const snapshotFiles = [path.join(ordinary, 'config.toml'), path.join(legacy, 'config.toml'), path.join(ordinary, 'hooks.json')];
  const digest = () => snapshotFiles.map(file => hash(fs.readFileSync(file)));
  const before = digest();
  const ctx = { engine: 'codex', workspace, acmProfile: 'demonotes' };
  const plain = prepare(policy, device, ctx, { ambient: env });
  const named = prepare(policy, device, { ...ctx, codexProfile: 'demonotes-fixture' }, { ambient: env });
  const old = prepare(policy, device, ctx, { ambient: environment(legacy) });
  assert.equal(plain.view.native.contract.skillIssues.length, changed.length);
  assert.equal(named.view.native.contract.skillsStatus, 'matched-static');
  assert.equal(old.view.native.contract.skillsStatus, 'matched-static');
  const store = new SessionStore(tmp);
  for (const plan of [plain, named, old]) assert.throws(() => store.apply(plan), { code: 'PLAN_BLOCKED' });
  const inspect = (ambient, args) => new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/strace', [...fence, spec.file, ...spec.prefix, ...args, 'app-server'], { cwd: workspace, env: ambient, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* exited */ } }, 12000);
    const results = {};
    let diagnostic = '';
    child.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-2000); });
    createInterface({ input: child.stdout }).on('line', line => {
      const row = JSON.parse(line);
      if (row.id === 2 || row.id === 3) { results[row.id] = row.result?.data?.[0] ?? row.error; if (Object.keys(results).length === 2) child.stdin.end(); }
    });
    child.stdin.on('error', () => {});
    child.on('error', reject);
    child.on('close', () => {
      clearTimeout(timer);
      if (!results[2]?.skills || !results[3]?.hooks || results[2].errors.length || results[3].errors.length) reject(new Error(`Incomplete isolated catalog: ${JSON.stringify(Object.entries(results).map(([id, row]) => [id, row?.errors ?? row?.message]))} ${diagnostic}`));
      else resolve({ skills: results[2].skills.filter(row => row.scope === 'user').map(row => [row.name, row.enabled, row.path]),
        fixtureRows: results[2].skills.filter(row => engineering.explicit.includes(row.name) || row.name === 'project-control'), hooks: results[3].hooks });
    });
    child.stdin.write([{ id: 1, method: 'initialize', params: { clientInfo: { name: 'acm-assembly-fixture', version: '1' }, capabilities: { experimentalApi: true } } },
      { method: 'initialized' }, { id: 2, method: 'skills/list', params: { cwds: [workspace], forceReload: true } },
      { id: 3, method: 'hooks/list', params: { cwds: [workspace] } }].map(value => JSON.stringify(value)).join('\n') + '\n');
  });
  // 0.178 rejects -p on app-server. Render the *native* named profile using
  // its supported debug command; don't emulate it with an unrelated -c flag.
  const render = (ambient, args) => {
    const child = spawnSync('/usr/bin/timeout', ['--kill-after=1s', '10s', '/usr/bin/strace', ...fence,
      spec.file, ...spec.prefix, ...args, 'debug', 'prompt-input', 'ACM_ASSEMBLY_FIXTURE'], { cwd: workspace, env: ambient,
      encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 12000 });
    assert.equal(child.status, 0, child.stderr);
    const rows = JSON.parse(child.stdout);
    return { text: child.stdout, index: rows.flatMap(row => (row.content ?? []).flatMap(item => (item.text ?? '').split('\n')))
      .filter(line => ids(engineering).includes(/^- ([^:]+):.*\(file:\s+.+\)\s*$/.exec(line)?.[1])) };
  };
  const baseline = await inspect(env, []), expected = await inspect(environment(legacy), []);
  const oldIndex = render(environment(legacy), []), namedIndex = render(env, nativeLaunchArgs(tmp, named));
  const baseIndex = render(env, []);
  assert.equal(baseline.skills.filter(([, enabled]) => enabled).length, engineering.visible.length + engineering.explicit.length);
  assert.equal(expected.skills.filter(([, enabled]) => enabled).length, demonotes.visible.length + demonotes.explicit.length);
  assert.equal(baseIndex.index.length, engineering.visible.length);
  assert.equal(namedIndex.index.length, demonotes.visible.length);
  assert.deepEqual(namedIndex.index, oldIndex.index);
  assert.ok(namedIndex.text.includes('ENGINEERING_FIXTURE') && !namedIndex.text.includes('DEMONOTES_FIXTURE'));
  const participantArgs = ['--model', 'gpt-6-sol', '-c', 'features.code_mode=false'];
  const ordinaryAgents = render(env, [...nativeLaunchArgs(tmp, named), ...participantArgs]).text;
  const demonotesAgents = render(environment(legacy), participantArgs).text;
  assert.ok(ordinaryAgents.includes('Engineering participant fixture') && !ordinaryAgents.includes('demonotes participant fixture'));
  assert.ok(oldIndex.text.includes('DEMONOTES_FIXTURE') && demonotesAgents.includes('demonotes participant fixture'));
  assert.ok(expected.hooks.length === 1 && expected.hooks[0].command.endsWith('DEMONOTES_FIXTURE'));
  assert.ok(baseline.hooks.length === 1 && baseline.hooks[0].command.endsWith('ENGINEERING_FIXTURE'));
  // Run the shipped standard CLI against the real local binary using only a
  // generic config + explicit workspace authorization; --version is model-free.
  const privateRoot = path.join(tmp, 'operator');
  put(path.join(privateRoot, 'config.toml'), 'version=1\n');
  put(path.join(privateRoot, 'device.toml'), encodeToml({ version: 1, platform: 'linux', allowedWorkspaces: [workspace],
    engines: { codex: { executable: spec.file } } }));
  put(path.join(privateRoot, 'profiles/foo.toml'), encodeToml({ skills: skillRows(engineering.visible.slice(0, 1), engineering.visible.slice(0, 1)) }));
  put(path.join(ordinary, 'independent.config.toml'), 'model_reasoning_effort="medium"\n');
  for (const args of [['--', 'codex', '--version'], ['--profile', 'foo', '--', 'codex', '--profile', 'independent', '--version']]) {
    const launch = spawnSync('/usr/bin/timeout', ['--kill-after=1s', '10s', '/usr/bin/strace', ...fence, process.execPath,
      fileURLToPath(new URL('../bin/acm.mjs', import.meta.url)), ...args], { cwd: workspace,
      env: { ...env, ACM_CONFIG_DIR: privateRoot }, encoding: 'utf8', timeout: 12000 });
    assert.equal(launch.status, 0, launch.stderr);
    assert.equal(launch.stdout.trim(), 'codex-cli 0.178.0');
  }
  const explicitId = engineering.explicit[0];
  const projectSkills = path.join(workspace, '.agents/skills');
  fs.mkdirSync(projectSkills, { recursive: true });
  put(path.join(projectSkills, 'project-control/SKILL.md'), '---\nname: project-control\ndescription: Project discovery control.\n---\n');
  fs.symlinkSync(path.join(skills, explicitId), path.join(projectSkills, explicitId), 'dir');
  const withAlias = await inspect(env, []);
  assert.ok(withAlias.fixtureRows.some(row => row.name === 'project-control' && row.scope === 'repo' && row.enabled));
  const aliasRows = withAlias.fixtureRows.filter(row => row.name === explicitId).map(({ scope, enabled, path: discovered }) => ({ scope, enabled,
    sameOrigin: fs.realpathSync(discovered) === path.join(skills, explicitId, 'SKILL.md') }));
  assert.deepEqual(aliasRows, [{ scope: 'user', enabled: true, sameOrigin: true }]);
  assert.deepEqual(render(env, []).index, baseIndex.index);
  const engineeringDevice = { ...device, workspaces: { demodev: [workspace] }, acmProfiles: { demodev: [workspace] } };
  const aliasPlan = prepare(policy, engineeringDevice, { ...ctx, acmProfile: 'demodev' }, { ambient: env });
  assert.deepEqual(aliasPlan.view.native.contract.sameOriginProjectAliases, [explicitId]);
  assert.equal(aliasPlan.view.native.contract.skillsStatus, 'matched-static');
  assert.throws(() => store.apply(aliasPlan), { code: 'PLAN_BLOCKED' });
  assert.deepEqual(digest(), before);
  console.log(JSON.stringify({ standardCliLaunch: 'real-local-version-only', installed: ids(engineering).length, skillIndexMatchesWithNativeProfile: true,
    needsEnable: changed.filter(id => from.has(id)).length, needsDisable: changed.filter(id => to.has(id)).length,
    userGuidanceStillFromOrdinaryRoot: true, participantStillFromOrdinaryRoot: true, sameOriginExplicitSkill: aliasRows,
    runtimeGate: named.view.native.contract.gate, modelCalls: 0 }));
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
