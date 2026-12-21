import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const [fixture, acm, policyFile, phase] = process.argv.slice(2);
assert.ok(path.isAbsolute(fixture) && path.isAbsolute(acm) && path.isAbsolute(policyFile));
assert.ok(['before', 'after'].includes(phase));
const { prepare, hash } = await import(pathToFileURL(path.join(acm, 'core/plan.mjs')));
const { nativeLaunchArgs } = await import(pathToFileURL(path.join(acm, 'core/native.mjs')));
const { probeVersion } = await import(pathToFileURL(path.join(acm, 'core/adapters.mjs')));
const { SessionStore } = await import(pathToFileURL(path.join(acm, 'core/store.mjs')));
const policy = phase === 'before' ? JSON.parse(fs.readFileSync(policyFile, 'utf8')) :
  (await import(pathToFileURL(path.join(acm, 'core/config.mjs')))).loadPolicy(policyFile, { allProfiles: true }).policy;
const attrs = JSON.parse(fs.readFileSync(path.join(fixture, 'fixture.json'), 'utf8'));
const home = path.join(fixture, 'home'), sourceRoot = path.join(fixture, 'catalog-sources');
const guidance = path.join(fixture, 'guidance');
fs.mkdirSync(guidance, { recursive: true, mode: 0o700 });
const normalized = 'CATALOG_PROBE_PLATFORM_GUIDANCE_ONLY; no external actions permitted.';
const device = { version: 1, platform: 'linux', roots: { guidance, 'skill-catalog': sourceRoot, 'gameplay-skill': sourceRoot,
  'plan-skill': sourceRoot, 'review-skill': sourceRoot }, workspaces: {}, instructionApprovals: {}, aliases: {} };
for (const [id, { source }] of Object.entries(policy.instructions)) {
  if (id !== 'izhangxin-platform') {
    fs.writeFileSync(path.join(guidance, source.path), `${normalized}\n`, { mode: 0o600 });
    device.instructionApprovals[id] = hash(normalized);
  }
}
for (const project of Object.keys(policy.projects)) {
  const cwd = path.join(fixture, 'workspaces', project);
  fs.mkdirSync(cwd, { recursive: true });
  fs.writeFileSync(path.join(cwd, 'AGENTS.md'), 'CATALOG_PROBE_NATIVE_PROJECT_GUIDANCE\n');
  device.workspaces[project] = [cwd];
}
const envFor = lane => ({ PATH: process.env.PATH, HOME: home, CODEX_HOME: path.join(fixture, 'state', lane), TMPDIR: fixture,
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', DISABLE_TELEMETRY: '1' });
const store = new SessionStore(fixture);
const snapshots = ['devops', 'notebook'].map(lane => path.join(envFor(lane).CODEX_HOME, 'config.toml'));
const before = snapshots.map(file => hash(fs.readFileSync(file)));
const spec = probeVersion(device, 'codex', { ambient: envFor('devops'), temp: fixture });
assert.equal(spec.version, '0.178.0');
const calls = 'connect,sendto,sendmsg,sendmmsg,io_uring_setup';
const fenced = args => ['-qq', '-f', '-o', '/dev/null', '-e', `inject=${calls}:error=EPERM`, spec.file, ...spec.prefix, ...args];
function list(cwd, env, args) {
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/strace', fenced([...args, 'app-server']), { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let answer;
    const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* process exited */ } }, 15000);
    createInterface({ input: child.stdout }).on('line', line => {
      let json;
      try { json = JSON.parse(line); } catch { return; }
      if (json.id === 2) { answer = json.result?.data?.[0]; child.stdin.end(); }
    });
    child.on('error', () => reject(new Error('Cannot start isolated catalog')));
    child.stdin.on('error', () => {});
    child.on('close', () => {
      clearTimeout(timer);
      if (!answer || answer.errors?.length) reject(new Error('Isolated skills/list did not return a clean catalog'));
      else resolve(answer.skills);
    });
    child.stdin.write([
      { id: 1, method: 'initialize', params: { clientInfo: { name: 'acm-full-catalog', version: '1' } } },
      { method: 'initialized' }, { id: 2, method: 'skills/list', params: { cwds: [cwd], forceReload: true } },
    ].map(msg => JSON.stringify(msg)).join('\n') + '\n');
  });
}
function render(cwd, env, args, skills) {
  const result = spawnSync('/usr/bin/timeout', ['--kill-after=1s', '12s', '/usr/bin/strace', ...fenced([...args, 'debug', 'prompt-input', 'ACM_CATALOG_CONTEXT_ONLY'])],
    { cwd, env, encoding: 'utf8', maxBuffer: 6 * 1024 * 1024, timeout: 15000 });
  assert.equal(result.status, 0, 'Isolated debug renderer failed');
  let rows;
  try { rows = JSON.parse(result.stdout); } catch { throw new Error('No structured debug render'); }
  const messages = rows.flatMap(row => (row.content ?? []).flatMap(item => typeof item.text === 'string' ? [item.text] : []));
  const indexLines = messages.flatMap(text => text.split('\n').filter(line => /^\s*- .*\(file:\s+.+\)\s*$/.test(line)));
  const names = indexLines.map(line => /^\s*- ([^:]+):/.exec(line)?.[1]);
  assert.ok(names.every(Boolean) && new Set(names).size === names.length, 'Skill render needs unique names');
  const allUser = new Set(skills.filter(row => row.scope === 'user').map(row => row.name));
  const user = names.filter(name => allUser.has(name));
  const tools = rows.filter(row => row.type === 'additional_tools').flatMap(row => row.tools);
  assert.ok(tools.length, 'The built-in tool schema was not rendered');
  return { messageBytes: messages.reduce((n, text) => n + Buffer.byteLength(text), 0),
    indexBytes: Buffer.byteLength(indexLines.join('\n') + '\n'), userIndex: user,
    otherIndex: names.filter(name => !allUser.has(name)), toolRows: tools.length,
    toolSchemaBytes: Buffer.byteLength(JSON.stringify(tools)), toolSchemaHash: hash(JSON.stringify(tools)),
    nonIndexInvariant: hash(messages.map(text => text.split('\n').filter(line => !indexLines.includes(line)).join('\n')).join('\0')) };
}
const targets = [['devops', 'devops', 'default'], ['notebook', 'notebook', 'default'], ['devops', 'mcbeam', 'developer'],
  ['devops', 'mcbeam', 'reviewer'], ['devops', 'zigo2048', 'developer'], ['devops', 'zigo2048', 'reviewer']];
for (const [lane, project, role] of targets) {
  const managed = Object.hasOwn(policy.projects, project);
  const cwd = device.workspaces[project]?.[0] ?? path.join(fixture, 'workspaces', project);
  fs.mkdirSync(cwd, { recursive: true });
  fs.writeFileSync(path.join(cwd, 'AGENTS.md'), 'CATALOG_PROBE_NATIVE_PROJECT_GUIDANCE\n');
  const env = envFor(lane);
  const platform = project === 'mcbeam' || project === 'zigo2048';
  const legacyArgs = platform ? ['-c', `developer_instructions=${JSON.stringify(normalized)}`] : [];
  const oldSkills = await list(cwd, env, legacyArgs);
  const found = oldSkills.filter(row => row.scope === 'user');
  assert.deepEqual(found.map(row => row.name).sort(), [...attrs.installed].sort(), 'Fixture physical catalog drift');
  const old = render(cwd, env, legacyArgs, oldSkills);
  assert.equal(old.userIndex.length, lane === 'notebook' ? 29 : 119, 'Live legacy index baseline changed');
  assert.equal(found.filter(row => row.enabled).length, lane === 'notebook' ? 30 : 120);
  const row = { phase, lane, project, role, reportedInstalledUser: found.length, reportedDisabled: found.filter(row => !row.enabled).length,
    legacy: { ...old, nonIndexInvariant: undefined, disabled: found.filter(s => !s.enabled).map(s => s.name).sort() } };
  if (!managed) { console.log(JSON.stringify({ ...row, managed: 'no-policy' })); continue; }
  const named = phase === 'after' && Object.hasOwn(policy.acmProfiles ?? {}, project);
  if (named) device.acmProfiles = { ...device.acmProfiles, [project]: [cwd] }; // synthetic fixture grant only
  const context = { engine: 'codex', ...(named ? { acmProfile: project } : { project }), ...(phase === 'before' ? { bot: 'terminal' } : {}), role, workspace: cwd };
  const plan = prepare(policy, device, context, { ambient: env });
  const parity = plan.view.native?.contract;
  if (phase === 'after' && parity?.skillsStatus === 'matched-static') {
    // This is a renderer-only proof on a hook/MCP-free fixture, NOT a runnable release.
    assert.ok(plan.view.issues.length, 'The real migration policy must not waive runtime evidence');
    assert.throws(() => store.apply(plan), { code: 'PLAN_BLOCKED' });
  } else if (plan.view.issues.length) {
    console.log(JSON.stringify({ ...row, managed: 'blocked', issues: plan.view.issues }));
    continue;
  }
  const args = nativeLaunchArgs(fixture, plan).filter(arg => arg !== '--no-daemon');
  const newSkills = await list(cwd, env, args);
  const next = render(cwd, env, args, newSkills);
  const removed = old.userIndex.filter(name => !next.userIndex.includes(name));
  const additions = next.userIndex.filter(name => !old.userIndex.includes(name));
  const disabled = new Map(newSkills.filter(s => s.scope === 'user').map(s => [s.name, s.enabled]));
  assert.ok(row.legacy.disabled.every(name => disabled.get(name) === false), 'Native disabled capability was enabled');
  assert.ok(removed.every(name => disabled.get(name) === false && plan.view.items.some(item => item.id === name && item.mode === 'disabled')), 'Unplanned skill exclusion');
  assert.deepEqual(additions, []);
  assert.deepEqual(next.otherIndex, old.otherIndex);
  assert.equal(next.toolSchemaHash, old.toolSchemaHash);
  assert.equal(disabled.size, attrs.installed.length);
  if (phase === 'after') {
    assert.equal(parity.skillsStatus, 'matched-static');
    assert.ok(!args.some(arg => arg.startsWith('skills.config=') || arg === '--profile' || arg === '-p'));
    assert.deepEqual(newSkills.map(({ name, scope, enabled, path: file }) => [name, scope, enabled, file]),
      oldSkills.map(({ name, scope, enabled, path: file }) => [name, scope, enabled, file]));
    assert.deepEqual(next.userIndex, old.userIndex);
    assert.equal(next.indexBytes, old.indexBytes);
  }
  console.log(JSON.stringify({ ...row, managed: phase === 'after' ? 'isolated-skill-parity-runtime-gated' : 'rendered',
    current: { ...next, nonIndexInvariant: undefined }, removed, additions,
    unchangedAfterRemovingIndex: old.nonIndexInvariant === next.nonIndexInvariant, currentManagedRegistry: plan.view.items.length, ...(named ? { acmProfile: project } : {}),
    ...(parity ? { verified: Object.fromEntries(Object.entries(parity.verified).map(([key, entries]) => [key, entries.length])), runtimeGate: parity.gate } : {}) }));
}
assert.deepEqual(snapshots.map(file => hash(fs.readFileSync(file))), before, 'Native settings changed during probe');
