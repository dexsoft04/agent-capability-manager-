import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { probeVersion } from '../core/adapters.mjs';
import { nativeLaunchArgs } from '../core/native.mjs';
import { prepare } from '../core/plan.mjs';
import { SessionStore } from '../core/store.mjs';
import { nativeFixture, put } from './native-fixture.mjs';

// Catalog and rendering probes run in a nonempty synthetic HOME. No turn/start, prompt RPC,
// real settings or login. Inject socket failures for native processes and their descendants.
const trace = '/usr/bin/strace';
const tracedCalls = 'connect,sendto,sendmsg,sendmmsg,io_uring_setup';
const traced = (spec, args) => ['-qq', '-f', '-o', '/dev/null', '-e', `trace=${tracedCalls}`, '-e', `inject=${tracedCalls}:error=EPERM`,
  spec.file, ...spec.prefix, ...args];
function command(spec, args, options) {
  // Bound the whole traced process group, not just the strace process with inherited pipes.
  const r = spawnSync('/usr/bin/timeout', ['--kill-after=1s', '8s', trace, ...traced(spec, args)],
    { ...options, timeout: 10000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' });
  assert.equal(r.status, 0, `Synthetic command ${args.at(-1)} failed (${r.error?.code ?? r.status}): ${(r.stderr ?? '').slice(-900)}`);
  return r.stdout;
}
function rpc(spec, args, options, input, select) {
  return new Promise((resolve, reject) => {
    const child = spawn(trace, traced(spec, args), { ...options, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let answer, diagnostics = '';
    const timer = setTimeout(() => { if (child.pid) try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already exited */ } }, 9000);
    child.stderr.on('data', (data) => { diagnostics = (diagnostics + data).slice(-900); });
    createInterface({ input: child.stdout }).on('line', (line) => {
      try { const msg = select(JSON.parse(line)); if (msg !== undefined) { answer = msg; child.stdin.end(); } } catch { /* ignore non-protocol lines */ }
    });
    child.stdin.on('error', () => {});
    child.on('error', reject);
    child.on('close', () => { clearTimeout(timer); if (answer !== undefined) resolve(answer); else reject(new Error(`No synthetic RPC reply: ${diagnostics}`)); });
    child.stdin.write(input.map((x) => JSON.stringify(x)).join('\n') + '\n');
  });
}

const f = nativeFixture();
const store = new SessionStore(f.temp);
const planOf = (engine, role, project) => prepare(f.policy, f.device, f.context(engine, role, project), { ambient: f.ambient(engine) });
function projection(engine, role, project) {
  const plan = planOf(engine, role, project);
  assert.deepEqual(plan.view.issues, []);
  const session = store.apply(plan);
  return { plan, session, args: nativeLaunchArgs(session.directory, plan), options: { cwd: plan.view.workspace, env: { ...f.ambient(engine), ...plan.native.envOverrides } } };
}
function snapshot(files) { return files.map((file) => fs.readFileSync(file, 'utf8')); }
try {
  assert.ok(process.env.ACM_PI_ENTRY && process.env.ACM_PI_SDK, 'Set ACM_PI_ENTRY and ACM_PI_SDK to the installed Pi CLI and SDK');
  command({ file: '/usr/bin/python3', prefix: [] }, ['-c', 'import errno, socket, sys; s = socket.socket(socket.AF_UNIX); assert s.connect_ex(sys.argv[1]) == errno.EPERM',
    path.join(f.temp, 'never-bound.sock')], { cwd: f.temp, env: f.ambient('codex') });
  const codex = probeVersion(f.device, 'codex', { ambient: f.ambient('codex'), temp: f.temp });
  const pi = probeVersion(f.device, 'pi', { ambient: f.ambient('pi'), temp: f.temp });
  assert.ok(codex.compatible && pi.compatible);
  const cxOptions = { cwd: f.work, env: { ...f.ambient('codex'), CODEX_HOME: f.codex } };
  const market = path.join(f.temp, 'market');
  const pluginName = 'acm-local-plugin';
  put(path.join(market, 'plugins', pluginName, '.codex-plugin/plugin.json'), JSON.stringify({ name: pluginName, description: 'Synthetic native plugin', skills: './skills/' }));
  put(path.join(market, 'plugins', pluginName, 'skills/plugin-native/SKILL.md'), '---\nname: plugin-native\ndescription: Synthetic installed plugin skill.\n---\nMarker.\n');
  put(path.join(market, '.agents/plugins/marketplace.json'), JSON.stringify({ name: 'acm-local', plugins: [{ name: pluginName,
    source: { source: 'local', path: `./plugins/${pluginName}` }, policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' }, category: 'Productivity' }] }));
  command(codex, ['plugin', 'marketplace', 'add', market], cxOptions);
  command(codex, ['plugin', 'add', `${pluginName}@acm-local`], cxOptions);
  const listCodex = async (options, overrides = []) => {
    const list = await rpc(codex, [...overrides, 'app-server'], options, [
      { id: 1, method: 'initialize', params: { clientInfo: { name: 'acm-native-offline', version: '1' } } },
      { method: 'initialized' }, { id: 2, method: 'skills/list', params: { cwds: [options.cwd], forceReload: true } },
    ], (msg) => msg.id === 2 ? msg : undefined);
    assert.ok(list.result, JSON.stringify(list.error));
    assert.deepEqual(list.result.data[0].errors, []);
    return list.result.data[0].skills.map((s) => [s.name, s.scope, s.enabled, s.path]);
  };
  const get = (rows, name) => rows.find(([n]) => n === name);
  const baseline = await listCodex(cxOptions);
  assert.equal(get(baseline, 'native-codex-disabled')[2], false);
  assert.equal(get(baseline, 'gameplay-e2e-testing')[2], true);
  assert.equal(get(baseline, 'notebook-review')[2], true);
  assert.ok(baseline.some((s) => s[0].endsWith('plugin-native') && s[3].includes('/plugins/cache/')));
  assert.ok(baseline.some((s) => s[0] === 'project-native' && s[1] === 'repo'));
  assert.ok(baseline.some((s) => s[1] === 'system'));
  const nativeFiles = [path.join(f.codex, 'config.toml'), path.join(f.codex, 'hooks.json'), path.join(f.codex, 'AGENTS.md'),
    path.join(f.pi, 'settings.json'), path.join(f.pi, 'APPEND_SYSTEM.md'), path.join(f.work, 'AGENTS.md')];
  const before = snapshot(nativeFiles);
  const review = projection('codex', 'reviewer');
  const dev = projection('codex', 'developer');
  const note = projection('codex', 'reviewer', 'notebook');
  const throughAppServer = ({ args }) => args.slice(3); // TUI -p and --no-daemon are not app-server flags.
  const [cvReview, cvDev] = await Promise.all([listCodex(review.options, throughAppServer(review)), listCodex(dev.options, throughAppServer(dev))]);
  const controls = async (options, overrides = []) => {
    const reply = await rpc(codex, [...overrides, 'app-server'], options, [
      { id: 1, method: 'initialize', params: { clientInfo: { name: 'acm-native-config', version: '1' } } },
      { method: 'initialized' }, { id: 2, method: 'config/read', params: { cwd: options.cwd, includeLayers: false } },
    ], (msg) => msg.id === 2 ? msg : undefined);
    assert.ok(reply.result, JSON.stringify(reply.error));
    const d = reply.result.config;
    return { approval: d.approval_policy, sandbox: d.sandbox_mode, hooks: d.features?.hooks };
  };
  const originalControls = await controls(cxOptions);
  assert.deepEqual(originalControls, { approval: 'on-request', sandbox: 'workspace-write', hooks: true });
  assert.deepEqual(await controls(review.options, throughAppServer(review)), originalControls);
  const unchanged = (rows, except) => rows.filter(([n]) => !except.includes(n)).sort();
  for (const [rows, hidden] of [[cvReview, ['notebook-review']], [cvDev, ['notebook-review', 'gameplay-e2e-testing']]]) {
    assert.deepEqual(unchanged(rows, hidden), unchanged(baseline, hidden));
    for (const id of hidden) assert.equal(get(rows, id)[2], false);
  }
  const render = ({ args, options }) => command(codex, [...args.filter((a) => a !== '--no-daemon'), 'debug', 'prompt-input', 'SYNTHETIC_INPUT_ONLY'], options);
  for (const [row, mark, roleMark] of [[review, 'MICROBEAM', 'Review role'], [dev, 'MICROBEAM', 'Development role'], [note, 'NOTEBOOK', 'Review role']]) {
    const text = render(row);
    assert.match(text, new RegExp(`NATIVE_PROJECT_${mark}`));
    assert.match(text, new RegExp(`NATIVE_CODEX_${mark === 'MICROBEAM' ? 'DEVOPS' : 'NOTEBOOK'}`));
    assert.match(text, new RegExp(roleMark));
  }
  for (const p of [dev, review, note]) store.rollback(p.session.id);
  assert.deepEqual((await listCodex(cxOptions)).sort(), baseline.sort());
  const codexCollision = put(path.join(f.work, '.agents/skills/collision/SKILL.md'), '---\nname: gameplay-e2e-testing\ndescription: Synthetic same-name source.\n---\n');
  assert.ok((await listCodex(cxOptions)).some((x) => x[0] === 'gameplay-e2e-testing' && x[3] === codexCollision));
  assert.match(planOf('codex').view.issues.join(), /同名来源不明/);
  fs.renameSync(path.dirname(codexCollision), path.join(f.temp, 'codex-negative'));
  console.log(JSON.stringify({ engine: 'codex', version: codex.version, system: baseline.filter((s) => s[1] === 'system').length,
    installedSyntheticPlugin: 1, baselineSkills: baseline.length, concurrentRoles: 2, instructionRenderings: 3, nativeControlsUnchanged: true, sameNameBlocked: true, rollback: true }));

  const piBase = { cwd: f.work, env: { ...f.ambient('pi'), PI_CODING_AGENT_DIR: f.pi } };
  const piCommands = (options, args = []) => rpc(pi, [...args, '--mode', 'rpc', '--offline'], options,
    [{ id: 'catalog', type: 'get_commands' }], (msg) => msg.id === 'catalog' && msg.success ? msg.data.commands : undefined);
  const getPi = async (options, args = []) => (await piCommands(options, args)).filter((x) => x.source === 'skill').map((x) => x.name).sort();
  const piBaseline = await getPi(piBase);
  assert.deepEqual(piBaseline, ['skill:native-pi-explicit', 'skill:native-pi-keep', 'skill:pi-global', 'skill:project-native']);
  const pr = projection('pi', 'reviewer'), pd = projection('pi', 'developer'), pn = projection('pi', 'reviewer', 'notebook');
  const [pReview, pDev, pNote] = await Promise.all([pr, pd, pn].map((p) => getPi(p.options, p.args)));
  assert.deepEqual(pReview, [...piBaseline, 'skill:gameplay-e2e-testing', 'skill:repo-practices'].sort());
  assert.deepEqual(pDev, [...piBaseline, 'skill:repo-practices'].sort());
  assert.deepEqual(pNote, [...piBaseline.filter((name) => name !== 'skill:project-native'), 'skill:notebook-review', 'skill:repo-practices'].sort());
  const sdk = command({ file: process.execPath, prefix: [] }, ['--input-type=module', '-e', `
    const lib = await import(process.argv[1]);
    const { readFileSync } = await import('node:fs');
    const agentDir = process.env.PI_CODING_AGENT_DIR;
    const cwd = process.cwd();
    const args = JSON.parse(process.argv[2]);
    const vals = key => args.flatMap((a, i) => a === key ? [args[i+1]] : []);
    const settingsManager = lib.SettingsManager.create(cwd, agentDir);
    settingsManager.setProjectTrusted(true);
    const loader = new lib.DefaultResourceLoader({cwd, agentDir, settingsManager, additionalSkillPaths:vals('--skill'), appendSystemPrompt:vals('--append-system-prompt')});
    await loader.reload();
    console.log(JSON.stringify({ explicit:loader.getSkills().skills.filter(s=>s.disableModelInvocation).map(s=>s.name).sort(),
      context:loader.getAgentsFiles().agentsFiles.map(s=>readFileSync(s.path,'utf8').trim()), append:loader.getAppendSystemPrompt() }));`,
  pathToFileURL(process.env.ACM_PI_SDK).href, JSON.stringify(pr.args)], pr.options);
  const observed = JSON.parse(sdk);
  assert.deepEqual(observed.explicit, ['gameplay-e2e-testing', 'native-pi-explicit']);
  assert.deepEqual(observed.context, ['NATIVE_PI_CONTEXT', 'NATIVE_PROJECT_MICROBEAM']);
  assert.match(observed.append[0], /NATIVE_PI_APPEND/);
  assert.match(observed.append[1], /Review role/);
  for (const p of [pr, pd, pn]) store.rollback(p.session.id);
  assert.deepEqual(await getPi(piBase), piBaseline);
  const piCollision = put(path.join(f.work, '.agents/skills/collision/SKILL.md'), '---\nname: gameplay-e2e-testing\ndescription: Synthetic same-name source.\n---\n');
  assert.ok((await getPi(piBase)).includes('skill:gameplay-e2e-testing'));
  assert.match(planOf('pi').view.issues.join(), /同名/);
  fs.renameSync(path.dirname(piCollision), path.join(f.temp, 'pi-negative'));
  const extSkill = put(path.join(f.temp, 'extension-resource/SKILL.md'), '---\nname: pi-extension-skill\ndescription: Synthetic dynamic skill.\n---\nMarker.\n');
  const extFile = path.join(f.pi, 'extensions/fixture.js');
  const dynamicDiscovery = (...files) => put(extFile, `export default (pi) => pi.on('resources_discover', async () => ({skillPaths:${JSON.stringify(files)}}));`);
  dynamicDiscovery(extSkill);
  const oneSource = await piCommands(piBase);
  const withExtension = oneSource.filter((x) => x.source === 'skill').map((x) => x.name).sort();
  assert.deepEqual(withExtension, [...piBaseline, 'skill:pi-extension-skill'].sort());
  assert.match(planOf('pi').view.issues.join(), /可能动态贡献技能/);
  const guidanceOnly = { ...f.policy, registry: {}, defaults: {}, platforms: {}, bots: { terminal: {}, 'orca-reviewer': {} },
    projects: { mcbeam: {}, notebook: {}, film: {} }, workspaceSkills: {}, roleSkills: {}, hooks: {} };
  const guidance = prepare(guidanceOnly, f.device, f.context('pi'), { ambient: f.ambient('pi') });
  assert.deepEqual(guidance.view.issues, []);
  const gs = store.apply(guidance);
  assert.deepEqual(await getPi(piBase, nativeLaunchArgs(gs.directory, guidance)), withExtension);
  store.rollback(gs.id);
  const otherExtSkill = put(path.join(f.temp, 'other-extension-resource/SKILL.md'), '---\nname: pi-extension-skill\ndescription: Different same-name candidate.\n---\nMarker.\n');
  dynamicDiscovery(extSkill, otherExtSkill);
  // The native renderer can pick a winner: even sourceInfo for the winner does not attest that it was unique.
  assert.deepEqual(await piCommands(piBase), oneSource);
  assert.equal(planOf('pi').view.native.reuse.status, 'not-certified');
  assert.deepEqual(snapshot(nativeFiles), before);
  console.log(JSON.stringify({ engine: 'pi', version: pi.version, nativeSkills: piBaseline.length, explicitSDK: observed.explicit.length,
    concurrentProfiles: 3, nativeContextAndAppend: true, sameNameBlocked: true, dynamicExtensionWithGuidanceOnly: 'preserved',
    dynamicExtensionWithSkills: 'blocked', dynamicDuplicateHiddenByRpcCatalog: true, rollback: true }));

  // Compare the same native -p with and without the ACM skill overlay on one actual debug surface.
  const workInHome = path.join(f.home, 'worktrees', 'microbeam');
  put(path.join(workInHome, 'AGENTS.md'), 'NATIVE_NAMED_MICROBEAM_PROJECT\n');
  put(path.join(f.codex, 'microbeam.config.toml'), 'model_reasoning_effort = "low"\ndeveloper_instructions = "NATIVE_MICROBEAM_DEVELOPER_GUIDANCE"\n');
  put(path.join(f.home, '.agents/skills/gameplay-e2e-testing/agents/openai.yaml'), 'policy:\n  allow_implicit_invocation: true\n');
  const namedInputs = [path.join(f.codex, 'config.toml'), path.join(f.codex, 'microbeam.config.toml'), path.join(workInHome, 'AGENTS.md')];
  const namedBefore = snapshot(namedInputs);
  const namedDevice = { ...f.device, workspaces: { ...f.device.workspaces, mcbeam: [workInHome] }, aliases: { 'mcbeam-main': workInHome } };
  const baselineNamed = render({ args: ['-p', 'microbeam'], options: { ...cxOptions, cwd: workInHome } });
  const namedPolicy = { ...f.policy, instructions: {}, workspaceSkills: { 'mcbeam-main': { 'gameplay-e2e-testing': 'universal' } } };
  const rendered = new Map();
  for (const role of ['reviewer', 'developer']) {
    const ctx = { ...f.context('codex', role), workspace: workInHome };
    const plan = prepare(namedPolicy, { ...namedDevice, instructionApprovals: {} }, ctx, { ambient: f.ambient('codex') });
    assert.deepEqual(plan.view.issues, []);
    assert.equal(plan.view.native.developerInstructions, 'native-unchanged');
    assert.equal(plan.view.instructions.target, null);
    const session = store.apply(plan);
    const args = nativeLaunchArgs(session.directory, plan);
    assert.deepEqual(args.slice(0, 3), ['--no-daemon', '-p', 'microbeam']);
    assert.ok(!args.some((a) => a.startsWith('developer_instructions=')));
    rendered.set(role, render({ args, options: { ...cxOptions, cwd: workInHome } }));
    store.rollback(session.id);
  }
  for (const text of [baselineNamed, ...rendered.values()]) {
    assert.match(text, /NATIVE_MICROBEAM_DEVELOPER_GUIDANCE/);
    assert.match(text, /NATIVE_NAMED_MICROBEAM_PROJECT/);
    assert.match(text, /native-codex-keep/);
    assert.doesNotMatch(text, /native-codex-disabled|Development role|Review role/);
  }
  assert.match(baselineNamed, /gameplay-e2e-testing/);
  assert.match(rendered.get('reviewer'), /gameplay-e2e-testing/);
  assert.doesNotMatch(rendered.get('developer'), /gameplay-e2e-testing/);
  assert.deepEqual(snapshot(namedInputs), namedBefore);
  const conflictCtx = { ...f.context('codex', 'reviewer'), workspace: workInHome };
  const required = structuredClone(f.policy);
  required.instructions.reviewer.requiresNative = true;
  assert.match(prepare(required, namedDevice, conflictCtx, { ambient: f.ambient('codex') }).view.issues.join(), /已有 developer_instructions/);
  console.log(JSON.stringify({ engine: 'codex', namedProfile: 'microbeam', sameSurface: 'debug prompt-input', baselineAndRoleRenderings: 3,
    namedDeveloperInstructionsPreserved: true, projectSkillSelectionObserved: true, requiredGuidanceConflictBlocked: true }));
  console.log(JSON.stringify({ liveModelCalls: 0, realHomeLaunches: 0 }));
} finally {
  fs.rmSync(f.temp, { recursive: true, force: true });
}