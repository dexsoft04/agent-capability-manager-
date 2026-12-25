import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { encodeToml, loadPolicy, resolveSelection } from '../core/config.mjs';
import { nativePlan } from '../core/native.mjs';

const cli = fileURLToPath(new URL('../bin/acm.mjs', import.meta.url));
const installer = fileURLToPath(new URL('../scripts/install-acm.mjs', import.meta.url));
const unix = { skip: !['linux', 'darwin'].includes(process.platform) };
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const ok = result => {
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
};
const denied = (result, reason) => {
  assert.equal(result.status, 2, result.stdout || result.stderr);
  assert.match(result.stderr, reason);
  assert.equal(result.stdout, '');
};

function fixture(t) {
  const temp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'acm-assembly-only-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const put = (relative, bytes) => {
    const file = path.join(temp, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, bytes, { mode: 0o600 });
    return file;
  };
  const abs = relative => path.join(temp, relative);
  const nativeRoot = abs('native');
  const work = abs('work');
  const home = abs('home');
  const env = { HOME: home, CODEX_HOME: nativeRoot, PATH: process.env.PATH, TMPDIR: temp };
  const call = (entry, ...args) => spawnSync(process.execPath, [entry, ...args], { env, cwd: work, encoding: 'utf8', timeout: 8000 });
  fs.mkdirSync(work);
  fs.mkdirSync(abs('work/.git'));
  const stub = put('stub.mjs', `if (process.argv[2] === '--version') console.log('codex-cli 0.178.0');
    else console.log(JSON.stringify({argv: process.argv.slice(2), cwd: process.cwd(), home: process.env.HOME, codex: process.env.CODEX_HOME}));`);
  const rules = put('library/rules/dev/AGENTS.md', 'Fixture global rules.\n');
  const instruction = 'Fixture independent developer text.\r\n';
  put('library/notes/sample.md', instruction);
  const device = { version: 1, platform: process.platform, allowedWorkspaces: [work], acmProfiles: { sample: [work] },
    roots: { rules: abs('library/rules'), instructions: abs('library/notes') },
    instructionApprovals: { 'sample.md': hash(instruction) }, engines: { codex: { executable: process.execPath, nodeEntry: stub } } };
  const saveDevice = () => put('home/.config/acm/device.toml', encodeToml(device));
  saveDevice();
  const policy = { version: 2, skills: { visible: ['alpha', 'beta'] }, mcp: { enabled: ['fixture-server'] },
    hooks: { require_native: true } };
  const profile = { rules: { file: 'dev/AGENTS.md' }, instructions: { file: 'sample.md' },
    skills: { disabled: ['beta'] }, subagents: { enabled: ['fixture_agent'] }, workflows: { explicit: ['example-flow'] },
    hooks: { require_native: false } };
  put('home/.agents/acm/config.toml', encodeToml(policy));
  put('home/.agents/acm/profiles/sample.toml', encodeToml(profile));
  for (const id of ['alpha', 'beta', 'example-flow']) put(`home/.agents/skills/${id}/SKILL.md`, `---\nname: ${id}\ndescription: Fixture skill.\n---\nExample.\n`);
  put('home/.agents/skills/example-flow/agents/openai.yaml', 'policy:\n  allow_implicit_invocation: false\n');
  put('native/agents/fixture.toml', encodeToml({ name: 'fixture_agent', description: 'Fixture role.', developer_instructions: 'Fixture.' }));
  fs.symlinkSync(rules, abs('native/AGENTS.md'));
  put('work/AGENTS.md', 'Fixture project rules.\n');
  put('work/AGENTS.override.md', 'Fixture project override.\n');
  put('native/dev.config.toml', 'model = "fixture-native-model"\n');
  const hookFile = abs('native/hooks.json');
  const command = '/usr/bin/true';
  const hooks = { SessionStart: [{ hooks: [{ type: 'command', command }] }] };
  const trust = 'sha256:' + hash(JSON.stringify({ event_name: 'session_start', hooks: [{ async: false, command, timeout: 600, type: 'command' }] }));
  const native = { features: { hooks: true }, approval_policy: 'on-request',
    mcp_servers: { 'fixture-server': { command: '/usr/bin/true' } },
    memories: { use_memories: true }, hooks: { state: { [hookFile + ':session_start:0:0']: { trusted_hash: trust } } } };
  const saveNative = () => put('native/config.toml', encodeToml(native));
  put('native/hooks.json', JSON.stringify({ hooks }));
  saveNative();
  return { abs, put, call, env, invoke: (...args) => call(cli, ...args), home, nativeRoot, work, device, saveDevice, policy, profile, native, saveNative, hooks, instruction };
}

test('assembly v2 merges IDs and uses one controlled native invocation without copying AGENTS or engine settings', unix, t => {
  const f = fixture(t);
  f.put('home/.agents/acm/profiles/bad.toml', 'broken = true');
  const selected = ok(f.invoke('preview', '--json', '--acm-profile', 'sample'));
  assert.deepEqual(selected.assembly.skills, [{ id: 'alpha', mode: 'visible', origin: 'unknown' },
    { id: 'beta', mode: 'disabled', origin: 'unknown' }]);
  assert.equal(selected.assembly.hooks.require_native, true);
  assert.equal(selected.executionAllowed, false);
  const v2 = ['--acm-profile', 'sample', '--engine', 'codex', '--', '-p', 'dev'];
  const view = ok(f.invoke('preview', '--json', ...v2));
  assert.equal(view.native.status, 'candidate');
  assert.equal(view.launchBlocked, undefined);
  assert.equal(view.native.selection.rules.status, 'native-file-matched');
  assert.equal(view.native.selection.instructions.status, 'session-instructions');
  assert.equal(view.native.selection.hooks.bindings.length, 1);
  assert.equal(view.native.selection.mcp[0].status, 'native-configured');
  assert.equal(view.native.selection.subagents[0].status, 'native-definition-matched');
  assert.equal(view.native.selection.workflows[0].via, 'native-skill');
  assert.equal(view.files.length, 0);
  assert.doesNotMatch(JSON.stringify(view), /Fixture independent developer text|\/usr\/bin\/true/);
  const raw = ['-p', 'dev', '--no-alt-screen', 'Synthetic prompt'];
  const originalNative = fs.readFileSync(f.abs('native/config.toml'), 'utf8');
  assert.deepEqual(ok(f.invoke('--profile', 'sample', '--expect', view.digest, '--', 'codex', ...raw)).argv.slice(-raw.length), raw);
  f.put('home/.agents/acm/config.toml', encodeToml({ ...f.policy, skills: { visible: ['beta'] } }));
  const { workflows, ...withoutWorkflow } = f.profile;
  f.put('home/.agents/acm/profiles/sample.toml', encodeToml(withoutWorkflow));
  const nativeProject = 'model = "project-native-model"\n[features]\nplugins = true\n';
  const projectConfig = f.put('work/.codex/config.toml', nativeProject);
  const supported = ok(f.invoke('preview', '--json', ...v2));
  assert.ok(supported.pollution.some(row => row.path === projectConfig && row.blocked === false &&
    row.reason === '项目含原生 Codex 配置'));
  assert.deepEqual(supported.issues, []);
  const ran = ok(f.invoke('--profile', 'sample', '--expect', supported.digest, '--', 'codex', ...raw));
  assert.deepEqual(ran.argv.slice(-raw.length), raw);
  assert.deepEqual(ran.argv.slice(0, 3), ['--no-daemon', '-c', `developer_instructions=${JSON.stringify(f.instruction)}`]);
  assert.ok(ran.argv.includes('mcp_servers.fixture-server.required=true'));
  assert.ok(ran.argv.some(arg => /beta\/SKILL.md",enabled=false/.test(arg)));
  assert.deepEqual([ran.cwd, ran.home, ran.codex], [f.work, f.home, f.nativeRoot]);
  const stub = f.device.engines.codex.nodeEntry;
  f.device.engines.codex.nodeEntry = f.put('work/workspace-engine.mjs', fs.readFileSync(stub));
  f.saveDevice();
  assert.deepEqual(ok(f.invoke('--env', 'sample', '--', 'codex', ...raw)), ran);
  f.device.engines.codex.nodeEntry = stub;
  f.saveDevice();
  assert.equal(fs.readFileSync(f.abs('native/config.toml'), 'utf8'), originalNative);
  assert.equal(fs.readFileSync(projectConfig, 'utf8'), nativeProject);
  const sessionRoot = fs.readdirSync(f.abs('.')).find(name => name.startsWith('acm-sessions-v1-'));
  assert.deepEqual(fs.readdirSync(f.abs(sessionRoot)), []);
  f.put('home/.agents/skills/beta/SKILL.md', '---\nname: beta\ndescription: Updated.\n---\nNew content.\n');
  denied(f.invoke('--profile', 'sample', '--expect', supported.digest, '--', 'codex', ...raw), /PREVIEW_DRIFT/);
  assert.notEqual(ok(f.invoke('preview', '--json', ...v2)).digest, supported.digest);
});

test('local readiness checks native MCP executables and doctor summarizes native registrations', unix, t => {
  const f = fixture(t);
  assert.match(f.invoke('check', 'sample').stdout, /^Env sample · ready on this device/m);
  const diagnosis = f.invoke('doctor', '--engine', 'codex', '--env', 'sample');
  assert.equal(diagnosis.status, 0, diagnosis.stderr);
  assert.match(diagnosis.stdout, /^Native codex · ready · version 0\.178\.0 · Hook registrations 1$/m);
  assert.ok(diagnosis.stdout.trim().split('\n').length <= 25);

  f.native.mcp_servers['fixture-server'].command = f.abs('missing-acm-fixture-mcp');
  f.saveNative();
  const check = f.invoke('check', 'sample', '--json');
  assert.equal(check.status, 2, check.stderr);
  assert.deepEqual(JSON.parse(check.stdout).missing, [{ kind: 'mcp', name: 'fixture-server',
    reason: 'missing-mcp-executable', detail: 'missing-acm-fixture-mcp' }]);
  assert.deepEqual(ok(f.invoke('doctor', '--engine', 'codex', '--env', 'sample', '--json')).issues, []);
});

test('a verified prefixed entry checks the wrapper’s Codex home and preserves native arguments', unix, t => {
  const f = fixture(t);
  f.put('home/.agents/acm/config.toml', 'version = 2\n');
  f.put('home/.agents/acm/profiles/sample.toml', '[instructions]\nfile="sample.md"\n');
  const nativeState = f.abs('home/profiles/notebook');
  const mask = process.umask(0o002);
  try {
    fs.mkdirSync(nativeState, { recursive: true, mode: 0o775 });
  } finally {
    process.umask(mask);
  }
  f.put('home/profiles/notebook/config.toml', 'model = "fixture-notebook"\n');
  f.put('home/profiles/notebook/skills/.system/sample-official/SKILL.md', '---\nname: sample-official\ndescription: Built in.\n---\n');
  const direct = f.put('bin/codex', `#!${process.execPath}\nconsole.log(JSON.stringify({ argv: process.argv.slice(2), root: process.env.CODEX_HOME, selection: process.env.ACM_ENVS }));\n`);
  const wrapper = f.put('bin/codex-alt', '#!/bin/sh\nexport CODEX_HOME="$HOME/profiles/notebook"\nexec codex "$@"\n');
  const freshWrapper = f.put('bin/codex-fresh', '#!/bin/sh\nexport CODEX_HOME="$HOME/fresh"\nexec codex "$@"\n');
  const utility = f.put('bin/codex-mode', '#!/bin/sh\nprintf \'"mode"\\n\'\n');
  for (const file of [direct, wrapper, freshWrapper, utility]) fs.chmodSync(file, 0o700);
  f.env.PATH = f.abs('bin') + path.delimiter + f.env.PATH;
  f.put('work/.env', 'ACM_ENVS=sample\n');

  const view = ok(f.invoke('preview', '--entry', 'codex-alt', '--porcelain=v1', '--', '--yolo', '--version'));
  assert.deepEqual(view.entry, { program: 'codex-alt', engine: 'codex' });
  assert.equal(view.native.root, nativeState);
  assert.equal(view.nativeArguments.mode, 'version');
  assert.equal(view.assemblySize.skills.byOrigin.official.visible, 1);
  assert.equal(view.assemblySize.instructionBytes, Buffer.byteLength(f.instruction));
  const raw = ['--yolo', 'value with spaces', '', '--', 'literal'];
  const native = ok(f.invoke('--', 'codex-alt', ...raw));
  assert.deepEqual(native.argv.slice(-raw.length), raw);
  assert.equal(native.root, nativeState);
  assert.equal(native.selection, 'sample');
  const wrapperPath = f.env.PATH;
  f.env.PATH = wrapperPath.split(path.delimiter).slice(1).join(path.delimiter);
  f.put('work/.env', `ACM_ENVS=sample\nPATH=${JSON.stringify(wrapperPath)}\n`);
  assert.deepEqual(ok(f.invoke('preview', '--entry', 'codex-alt', '--json')).entry, view.entry);
  assert.deepEqual(ok(f.invoke('--', 'codex-alt', ...raw)), native);
  f.env.PATH = wrapperPath;
  f.put('work/.env', 'ACM_ENVS=sample\n');
  const fresh = ok(f.invoke('preview', '--entry', 'codex-fresh', '--porcelain=v1'));
  assert.equal(fresh.native.root, f.abs('home/fresh'));
  assert.equal(fs.existsSync(f.abs('home/fresh')), false);
  const freshRun = ok(f.invoke('--', 'codex-fresh', '--version'));
  assert.equal(freshRun.argv.at(-1), '--version');
  assert.equal(freshRun.root, f.abs('home/fresh'));
  assert.equal(fs.existsSync(f.abs('home/fresh')), false);
  assert.equal(ok(f.invoke('--', 'codex-mode')), 'mode');
  const policy = f.put('home/profiles/notebook/acm.toml', 'version = 2\n');
  denied(f.invoke('--policy', policy, '--', 'codex-alt', '--version'), /CONFIG_TRUST/);

  const configFile = 'home/profiles/notebook/config.toml';
  const profileFile = 'home/.agents/acm/profiles/sample.toml';
  const nativeConfig = encodeToml({ skills: { config: [{ path: f.abs('home/.agents/skills/alpha/SKILL.md'), enabled: false }] } });
  f.put(configFile, nativeConfig);
  f.put(profileFile, encodeToml({ rules: f.profile.rules, instructions: f.profile.instructions, skills: { visible: ['alpha', 'beta'] } }));
  const guide = path.join(nativeState, 'AGENTS.md');
  const missingTarget = f.abs('removed/generated/AGENTS.md');
  fs.symlinkSync(missingTarget, guide);
  const partial = ok(f.invoke('preview', '--entry', 'codex-alt', '--porcelain=v1'));
  assert.deepEqual(partial.issues, []);
  assert.equal(partial.launchBlocked, undefined);
  assert.equal(partial.native.assemblyMode, 'best-effort');
  for (const warning of [/原生规则文件缺失\/失效/, /独立指令.*原生发现不可核对/, /技能 alpha：Skill 被原生禁用/]) {
    assert.match(partial.native.warnings.join('\n'), warning);
  }
  assert.deepEqual(partial.native.selection.skills.map(({ id, status }) => [id, status]), [
    ['alpha', 'skipped'], ['beta', 'native-skill-matched'], ['sample-official', 'native-skill-matched'],
  ]);
  const partialRun = ok(f.invoke('--', 'codex-alt', '--yolo', '--version'));
  assert.deepEqual(partialRun.argv, ['--no-daemon', '--yolo', '--version']);
  assert.equal(fs.readlinkSync(guide), missingTarget);
  assert.equal(fs.readFileSync(path.join(nativeState, 'config.toml'), 'utf8'), nativeConfig);

  f.put(configFile, 'invalid = [\n');
  const unparsed = ok(f.invoke('preview', '--entry', 'codex-alt', '--porcelain=v1'));
  assert.match(unparsed.native.warnings.join('\n'), /Codex 配置仅支持可验证/);
  assert.deepEqual(ok(f.invoke('--', 'codex-alt', '--version')).argv, ['--version']);
  f.put(profileFile, 'invalid = [\n');
  denied(f.invoke('--', 'codex-alt', '--version'), /语法无效/);
});

test('a verified entry owns a missing native profile without relaxing explicit profile checks', unix, t => {
  const temp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'acm-entry-profile-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const home = path.join(temp, 'home'), work = path.join(temp, 'work'), root = path.join(home, 'notebook');
  fs.mkdirSync(home), fs.mkdirSync(work);
  const ambient = { HOME: home, CODEX_HOME: root, PATH: process.env.PATH, TMPDIR: temp };
  const plan = (entryProfile, entryRoot = true) => nativePlan('codex', null, work, [], () => null, false,
    ambient, home, () => false, 'doc', undefined, undefined, [], undefined, entryProfile, entryRoot);
  const wrapped = plan(true);
  assert.deepEqual(wrapped.issues, []);
  assert.equal(wrapped.view.root, root);
  assert.equal(wrapped.args.includes('--profile'), false);
  fs.mkdirSync(root);
  const explicit = plan(false, false);
  assert.match(explicit.issues.join('\n'), /找不到主动选择的 Codex 引擎配置文件/);
  fs.mkdirSync(path.join(root, 'doc.config.toml'));
  assert.match(plan(true).issues.join('\n'), /找不到主动选择的 Codex 引擎配置文件/);
});

test('the shared loader ignores sibling profiles and a named layer needs no native engine', unix, t => {
  const f = fixture(t);
  const file = f.abs('home/.agents/acm/config.toml');
  f.put('home/.agents/acm/profiles/unrelated.toml', 'unsupported = true');
  f.put('home/.agents/acm/profiles/renamed.toml', encodeToml(f.profile));
  const shared = loadPolicy(file);
  assert.deepEqual(shared.profileFiles, []);
  assert.equal(resolveSelection(shared.policy, undefined, {}).assembly.rules, undefined);
  assert.throws(() => loadPolicy(file, { allProfiles: true }), /无效字段/);
  const { policy, profileFiles } = loadPolicy(file, { profile: 'renamed' });
  assert.deepEqual(profileFiles, [f.abs('home/.agents/acm/profiles/renamed.toml')]);
  const withoutEngine = resolveSelection(policy, undefined, { acmProfile: 'renamed' });
  const otherEngine = resolveSelection(policy, undefined, { acmProfile: 'renamed', engine: 'pi' });
  assert.deepEqual(otherEngine.assembly, withoutEngine.assembly);
  assert.deepEqual(ok(f.invoke('preview', '--json', '--acm-profile', 'renamed')).assembly, { ...withoutEngine.assembly,
    skills: withoutEngine.assembly.skills.map(row => ({ ...row, origin: 'unknown' })) });
  f.device.acmProfiles.renamed = [f.work];
  f.saveDevice();
  if (process.platform === 'linux') {
    const preview = ok(f.invoke('preview', '--json', '--env', 'renamed', '--engine', 'pi'));
    assert.equal(preview.env, 'renamed');
    assert.equal(preview.instructions.status, 'session-append');
    assert.equal(preview.nativeHookDiscovery, 'preserved');
    assert.deepEqual(preview.unsupported.workflows, [{ id: 'example-flow', mode: 'explicit' }]);
  } else denied(f.invoke('--profile', 'renamed', '--', 'pi'), /暂无 version = 2 装配适配/);
});

test('v2 diff compares saved TOML selections independently of generated files', unix, t => {
  const f = fixture(t);
  const engine = ['--engine', 'codex'];
  const named = [...engine, '--acm-profile', 'sample'];
  const desired = ok(f.invoke('preview', '--json', ...named));
  const initial = ok(f.invoke('diff', '--json', ...named)).assembly;
  assert.deepEqual(initial.mcp, [{ id: 'fixture-server', from: null, to: 'enabled' }]);
  assert.deepEqual(initial.requireNativeHooks, { from: false, to: true });
  const session = ok(f.invoke('apply', '--json', ...named, '--expect', desired.digest));
  assert.deepEqual(ok(f.invoke('diff', '--json', '--against', session.id, ...named)).assembly, {});
  const compared = ok(f.invoke('diff', '--json', '--against', session.id, ...engine));
  assert.deepEqual(compared.files, []);
  assert.deepEqual(compared.assembly, {
    rules: { from: 'dev/AGENTS.md', to: null },
    instructions: { from: 'sample.md', to: null },
    skills: [{ id: 'beta', from: 'disabled', to: 'visible' }],
    subagents: [{ id: 'fixture_agent', from: 'enabled', to: null }],
    workflows: [{ id: 'example-flow', from: 'explicit', to: null }],
  });
  const manifest = path.join(session.directory, 'acm-manifest.json');
  const previousFormat = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  delete previousFormat.assembly;
  fs.writeFileSync(manifest, JSON.stringify(previousFormat));
  assert.deepEqual(ok(f.invoke('diff', '--json', '--against', session.id, ...engine)).assembly, { previous: 'unrecorded' });
  assert.equal(ok(f.invoke('rollback', '--json', '--session', session.id)).removed, true);
});

test('missing, colliding, untrusted and unsupported required selections fail closed', unix, t => {
  const f = fixture(t);
  const launch = (...args) => f.invoke('--profile', 'sample', '--', 'codex', ...args);
  const profile = f.abs('home/.agents/acm/profiles/sample.toml');
  fs.copyFileSync(profile, f.abs('home/.agents/acm/profiles/copy.toml'));
  assert.equal(ok(f.invoke('--env', 'copy', '--', 'codex')).cwd, f.work);
  f.put('home/.agents/acm/profiles/collision.toml', '[skills]\nvisible=["alpha"]\nexplicit=["alpha"]\n');
  denied(f.invoke('preview', '--json', '--acm-profile', 'collision'), /ASSEMBLY_CONFLICT/);
  const file = f.abs('library/notes/sample.md');
  fs.renameSync(file, file + '.old');
  denied(launch(), /独立|instructions\.file/);
  fs.renameSync(file + '.old', file);
  f.put('library/notes/sample.md', 'Unapproved update.\n');
  denied(launch(), /内容批准/);
  f.put('library/notes/sample.md', f.instruction);
  f.put('native/dev.config.toml', 'developer_instructions="Conflicting native text"\n');
  const native = ok(f.invoke('preview', '--json', '--acm-profile', 'sample', '--engine', 'codex', '--', '-p', 'dev'));
  assert.deepEqual(native.nativeArguments.sources, [{ option: '-p', kind: 'profile', value: 'dev' }]);
  assert.equal(native.native.selection.instructions.status, 'session-instructions');
  assert.deepEqual(ok(launch('-p', 'dev')).argv.slice(-2), ['-p', 'dev']);
  denied(f.invoke('run', '--engine', 'codex', '--env', 'sample', '-p', 'dev'), /developer_instructions.*冲突/);
  f.put('native/dev.config.toml', encodeToml({ developer_instructions: f.instruction }));
  const matching = ok(f.invoke('preview', '--json', '--acm-profile', 'sample', '--engine', 'codex', '-p', 'dev'));
  assert.equal(matching.native.selection.instructions.status, 'native-instructions-matched');
  assert.deepEqual(ok(launch('-p', 'dev')).argv.slice(-2), ['-p', 'dev']);
  const projectSkill = f.put('work/.agents/skills/alpha/SKILL.md', '---\nname: alpha\ndescription: Duplicate.\n---\n');
  denied(launch(), /同名/);
  fs.rmSync(projectSkill);
  f.put('native/AGENTS.override.md', 'Other user rule.\n');
  denied(launch(), /AGENTS\.override\.md.*不同原件/);
  fs.rmSync(f.abs('native/AGENTS.override.md'));
  delete f.native.mcp_servers['fixture-server'];
  f.saveNative();
  denied(launch(), /MCP fixture-server/);
  f.native.mcp_servers['fixture-server'] = { command: '/usr/bin/true' };
  f.saveNative();
  f.hooks.SessionStart[0].hooks[0].command = '/usr/bin/false';
  f.put('native/hooks.json', JSON.stringify({ hooks: f.hooks }));
  denied(launch(), /当前定义的信任/);

  if (process.platform === 'linux') {
    const preview = ok(f.invoke('preview', '--json', '--env', 'sample', '--engine', 'pi'));
    assert.equal(preview.nativeHookDiscovery, 'preserved');
    assert.deepEqual(preview.issues, []);
    assert.deepEqual(preview.unsupported.mcp, [{ id: 'fixture-server', mode: 'enabled' }]);
  } else denied(f.invoke('--profile', 'sample', '--', 'pi'), /暂无 version = 2/);
});

test('an exact native pointer to a portable environment rule is still not session projection', unix, t => {
  const f = fixture(t);
  const candidate = f.put('library/rules/AGENTS.sample.md', 'Portable environment rule.\n');
  fs.unlinkSync(f.abs('native/AGENTS.md'));
  fs.symlinkSync(candidate, f.abs('native/AGENTS.md'));
  f.put('home/.agents/acm/config.toml', 'version = 2\n');
  f.put('home/.agents/acm/profiles/sample.toml', '[rules]\nfile = "AGENTS.sample.md"\n');
  assert.equal(ok(f.invoke('preview', '--json', '--acm-profile', 'sample', '--engine', 'codex')).native.selection.rules.status, 'native-file-matched');
  denied(f.invoke('--profile', 'sample', '--', 'codex'), /SESSION_PROJECTION_UNVERIFIED/);
});

test('a verified Git linked checkout preserves assembly sources and rejects conflicting or foreign pointers', { skip: process.platform !== 'linux' }, t => {
  const beforeMask = process.umask(0o077);
  t.after(() => process.umask(beforeMask));
  const f = fixture(t);
  const primary = f.abs('primary with spaces');
  fs.rmdirSync(f.work + '/.git');
  const git = (cwd, ...args) => {
    const result = spawnSync('/usr/bin/git', args, { cwd, encoding: 'utf8',
      env: { HOME: f.home, PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  fs.mkdirSync(primary);
  git(primary, 'init', '-q');
  git(primary, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-q', '--allow-empty', '-m', 'Fixture');
  const preview = () => f.invoke('preview', '--json', '--env', 'sample', '--engine', 'codex');
  git(f.work, 'init', '-q');
  assert.equal(ok(preview()).native.selection.mcp[0].status, 'native-configured');
  fs.rmSync(path.join(f.work, '.git'), { recursive: true });
  fs.unlinkSync(path.join(f.work, 'AGENTS.md'));
  fs.unlinkSync(path.join(f.work, 'AGENTS.override.md'));
  git(primary, 'worktree', 'add', '-q', '--detach', f.work);
  f.put('work/AGENTS.md', 'Fixture project rules.\n');
  const verified = ok(preview());
  assert.deepEqual(verified.native.linkedWorktree, { primary, status: 'verified-worktree' });
  assert.equal(verified.native.selection.mcp[0].status, 'native-configured');
  assert.equal(verified.native.selection.hooks.bindings.length, 1);
  const native = fs.readFileSync(f.abs('native/config.toml'));
  const primaryHook = f.put('primary with spaces/.codex/hooks.json', '{"hooks":{}}');
  assert.deepEqual(ok(preview()).issues, []);
  fs.unlinkSync(primaryHook);
  fs.rmdirSync(path.dirname(primaryHook));
  const shadow = f.put('primary with spaces/.agents/skills/alpha/SKILL.md', 'PRIMARY_CONFLICT');
  assert.deepEqual(ok(preview()).issues, []);
  fs.unlinkSync(shadow);
  fs.rmdirSync(path.dirname(shadow));
  fs.rmdirSync(path.dirname(path.dirname(shadow)));
  const linkedHook = f.put('work/.codex/hooks.json', '{"hooks":{}}');
  assert.deepEqual(ok(preview()).issues, []);
  fs.unlinkSync(linkedHook);
  const pointer = f.abs('work/.git');
  const admin = git(f.work, 'rev-parse', '--absolute-git-dir');
  for (const dir of [f.work, admin, path.dirname(admin)]) fs.chmodSync(dir, 0o775);
  for (const file of [pointer, path.join(admin, 'gitdir')]) fs.chmodSync(file, 0o664);
  assert.deepEqual(ok(preview()).native.linkedWorktree, verified.native.linkedWorktree);
  const original = fs.readFileSync(pointer);
  fs.writeFileSync(path.join(admin, 'gitdir'), f.abs('unregistered/.git') + '\n');
  assert.match(JSON.parse(preview().stdout).issues.join(), /reciprocal registration/);
  fs.writeFileSync(path.join(admin, 'gitdir'), pointer + '\n');
  const fork = f.abs('separate-checkout');
  git(primary, 'worktree', 'add', '-q', '--detach', fork);
  fs.writeFileSync(pointer, fs.readFileSync(path.join(fork, '.git')));
  assert.match(JSON.parse(preview().stdout).issues.join(), /reciprocal registration/);
  fs.writeFileSync(pointer, 'gitdir: ' + primary + '/.git\n');
  assert.match(JSON.parse(preview().stdout).issues.join(), /standard sibling checkout attachment/);
  fs.writeFileSync(pointer, original);
  // A Git-only configuration does not feed Codex assembly or project trust.
  const include = f.put('ignored-config-scope', '[core]\nworktree = /invalid-fixture-worktree\n');
  git(primary, 'config', 'include.path', include);
  assert.equal(ok(preview()).native.selection.hooks.bindings.length, 1);
  const instructions = f.device.roots.instructions;
  f.device.roots.instructions = primary;
  f.saveDevice();
  assert.match(JSON.parse(preview().stdout).issues.join(), /ACM 配置或资产根位于主检出目录/);
  f.device.roots.instructions = instructions;
  f.saveDevice();
  assert.deepEqual(fs.readFileSync(f.abs('native/config.toml')), native);
});

test('Linux reuses matching already-discovered standard Skills independently of engine version', { skip: process.platform !== 'linux' }, t => {
  const f = fixture(t);
  const { workflows, ...profile } = f.profile;
  const launch = () => f.invoke('--profile', 'sample', '--', 'codex', '-p', 'dev');
  const stub = f.abs('stub.mjs');
  const source = fs.readFileSync(stub, 'utf8');
  f.put('home/.agents/acm/profiles/sample.toml', encodeToml({ ...profile, skills: { disabled: ['beta'], explicit: ['alpha'] } }));
  denied(launch(), /Skill 原生调用方式与请求不一致/);
  f.put('home/.agents/skills/alpha/agents/openai.yaml', 'policy:\n  allow_implicit_invocation: false\n');
  const initial = ok(launch());
  fs.writeFileSync(stub, source.replace('0.178.0', '0.179.0'));
  const ran = ok(launch());
  assert.deepEqual(ran.argv, initial.argv);
  fs.writeFileSync(stub, source.replace('0.178.0', '0.180.0'));
  assert.deepEqual(ok(launch()).argv, ran.argv);
  assert.ok(ran.argv.includes('dev'));
  const switches = ran.argv.filter(arg => arg.startsWith('skills.config='));
  assert.equal(switches.length, 1);
  assert.match(switches[0], /beta\/SKILL.md",enabled=false/);
  assert.doesNotMatch(switches[0], /alpha\/SKILL.md|enabled=true/);
  f.native.skills = { config: [{ path: f.abs('home/.agents/skills/alpha/SKILL.md'), enabled: false }] };
  f.saveNative();
  denied(launch(), /Skill 被原生禁用/);
});

test('default ACM HOME can link only to its pinned root and CLI install/remove is scoped to the current HOME', unix, t => {
  const f = fixture(t);
  const logical = f.abs('home/.agents/acm'), truth = f.abs('library/acm');
  fs.renameSync(logical, truth);
  fs.symlinkSync(truth, logical);
  denied(f.invoke('preview', '--json'), /policyRoot/);
  f.device.policyRoot = truth;
  f.saveDevice();
  assert.ok(ok(f.invoke('preview', '--json')).assembly.skills.length);
  assert.equal(ok(f.invoke('--profile', 'sample', '--', 'codex')).cwd, f.work);
  const { workflows, ...withoutWorkflow } = f.profile;
  f.put('library/acm/config.toml', encodeToml({ ...f.policy, skills: { visible: ['beta'] } }));
  f.put('library/acm/profiles/sample.toml', encodeToml(withoutWorkflow));
  assert.ok(ok(f.invoke('--profile', 'sample', '--', 'codex')).argv.length);
  const actual = f.abs('library/acm/profiles/sample.toml');
  fs.renameSync(actual, actual + '.bak');
  fs.symlinkSync(actual + '.bak', actual);
  denied(f.invoke('preview', '--json', '--acm-profile', 'sample'), /ACM_PROFILE_SOURCE/);
  fs.unlinkSync(logical);
  fs.symlinkSync(f.work, logical);
  assert.deepEqual(ok(f.invoke('preview', '--json')).assembly.skills, []);
  denied(f.invoke('preview', '--json', '--env', 'sample'), /policyRoot/);
  const xc = f.put('library/personal/example/SKILL.md', 'Fixture');
  const tc = f.put('library/third-party/another/SKILL.md', 'Fixture');
  f.device.roots['skills-personal'] = path.dirname(path.dirname(xc));
  f.device.roots['skills-third-party'] = path.dirname(path.dirname(tc));
  f.saveDevice();
  assert.deepEqual(ok(f.invoke('asset-path', '--json', '--kind', 'third-party', '--id', 'new-skill')),
    { kind: 'third-party', id: 'new-skill', root: path.dirname(path.dirname(tc)), destination: f.abs('library/third-party/new-skill'), exists: false });
  assert.equal(ok(f.invoke('asset-path', '--json', '--kind', 'personal', '--id', 'example')).exists, true);
  const command = ok(f.call(installer, 'install'));
  assert.equal(command.path, f.abs('home/.local/bin/acm'));
  assert.equal(spawnSync(command.path, ['--help'], { cwd: f.work, env: { HOME: f.home, PATH: process.env.PATH }, encoding: 'utf8' }).status, 0);
  assert.equal(ok(f.call(installer, 'status')).status, 'installed');
  assert.equal(ok(f.call(installer, 'uninstall')).status, 'absent');
  assert.equal(fs.existsSync(command.path), false);
  f.put('home/.local/bin/acm', 'unrelated');
  denied(f.call(installer, 'install'), /INSTALL_CONFLICT/);
  assert.equal(fs.readFileSync(command.path, 'utf8'), 'unrelated');
});

test('verified direct Linux Skill aliases retain their standard discovery placement', { skip: process.platform !== 'linux' }, t => {
  const f = fixture(t);
  const logical = f.abs('home/.agents/skills/alpha');
  const canonical = f.put('library/approved/alpha/SKILL.md', fs.readFileSync(path.join(logical, 'SKILL.md')));
  const unmanaged = f.put('library/external/beta/SKILL.md', fs.readFileSync(f.abs('home/.agents/skills/beta/SKILL.md')));
  f.device.roots['skills-personal'] = f.abs('library/approved');
  f.saveDevice();
  fs.renameSync(logical, f.abs('library/unused-alpha'));
  fs.renameSync(f.abs('home/.agents/skills/beta'), f.abs('library/unused-beta'));
  fs.symlinkSync(path.dirname(canonical), logical);
  fs.symlinkSync(path.dirname(unmanaged), f.abs('home/.agents/skills/beta'));
  const selection = () => ok(f.invoke('preview', '--json', '--engine', 'codex')).native.selection.skills;
  assert.deepEqual(selection().map(({ placement }) => placement), ['standard-user', 'standard-user']);

  // A link through a second alias may reach the same file but is not a direct standard entry.
  fs.unlinkSync(logical);
  const indirect = f.abs('library/alpha-alias');
  fs.symlinkSync(path.dirname(canonical), indirect);
  fs.symlinkSync(indirect, logical);
  assert.equal(selection().find(({ id }) => id === 'alpha').placement, undefined);

  fs.unlinkSync(logical);
  const other = f.put('library/elsewhere/alpha/SKILL.md', fs.readFileSync(canonical));
  fs.symlinkSync(path.dirname(other), logical);
  const mismatch = f.invoke('preview', '--json', '--engine', 'codex');
  assert.equal(mismatch.status, 2);
  assert.ok(JSON.parse(mismatch.stdout).issues.some(issue => issue.includes('可信技能库原件不一致')));
});

test('third-party installation and profile selection do not widen native discovery', unix, t => {
  const f = fixture(t);
  const root = f.abs('library/third-party');
  fs.mkdirSync(root, { mode: 0o700 });
  f.device.roots['skills-third-party'] = root;
  f.device.acmProfiles.foo = [f.work];
  f.device.acmProfiles.bar = [f.work];
  f.saveDevice();
  f.put('home/.agents/acm/config.toml', 'version = 2\n');
  f.put('home/.agents/acm/profiles/bar.toml', '');
  const before = ok(f.invoke('preview', '--json'));
  const target = ok(f.invoke('asset-path', '--json', '--kind', 'third-party', '--id', 'unseen'));
  assert.equal(target.exists, false);
  f.put('library/third-party/unseen/SKILL.md', '---\nname: unseen\ndescription: Fixture.\n---\nUnseen.\n');
  assert.equal(ok(f.invoke('asset-path', '--json', '--kind', 'third-party', '--id', 'unseen')).exists, true);
  assert.deepEqual(ok(f.invoke('preview', '--json')), before);
  f.put('home/.agents/acm/profiles/foo.toml', '[skills]\nvisible=["unseen"]\n');
  assert.deepEqual(ok(f.invoke('preview', '--json', '--acm-profile', 'foo')).assembly.skills, [{ id: 'unseen', mode: 'visible', origin: 'unknown' }]);
  const live = f.invoke('preview', '--json', '--acm-profile', 'foo', '--engine', 'codex');
  assert.equal(live.status, 2);
  assert.deepEqual(JSON.parse(live.stdout).native.selection.skills[0],
    { id: 'unseen', mode: 'visible', origin: 'third-party', status: 'blocked', asset: 'third-party', nativeDiscovery: 'missing' });
  denied(f.invoke('--profile', 'foo', '--', 'codex'), /ID 已解析到可信技能库/);
  assert.deepEqual(ok(f.invoke('--', 'codex')).argv, []);
  assert.deepEqual(ok(f.invoke('--profile', 'bar', '--', 'codex')).argv, []);
  assert.ok(!fs.existsSync(f.abs('home/.agents/skills/unseen')));
  fs.symlinkSync(f.work, path.join(root, 'escape'));
  denied(f.invoke('asset-path', '--kind', 'third-party', '--id', 'escape'), /CONFIG_TRUST/);
  denied(f.invoke('asset-path', '--kind', 'third-party', '--id', '../work'), /技能 ID/);
  f.device.roots['skills-third-party'] = f.work;
  f.saveDevice();
  denied(f.invoke('asset-path', '--kind', 'third-party', '--id', 'unseen'), /CONFIG_TRUST/);
});

test('common capabilities carry through an empty profile, with per-ID and whole-file overrides', unix, t => {
  const f = fixture(t);
  const common = { version: 2, rules: { file: 'dev/AGENTS.md' },
    hooks: { require_native: true, enabled: ['optional_gate', 'keep_gate'] },
    skills: { visible: ['alpha'], disabled: ['beta'] },
    subagents: { enabled: ['executor', 'verifier', 'other_agent'] }, workflows: { explicit: ['example-flow'] } };
  const shared = f.put('override/config.toml', encodeToml(common));
  f.put('override/profiles/ordinary.toml', '# Inherit shared selections.\n');
  f.put('override/profiles/only-beta.toml', '[skills]\nvisible=["beta"]\n');
  f.put('override/profiles/notes.toml', '[rules]\nfile="notes/AGENTS.md"\n[hooks]\ndisabled=["optional_gate"]\n' +
    '[subagents]\ndisabled=["executor","verifier"]\n[workflows]\ndisabled=["example-flow"]\n');
  f.env.ACM_CONFIG_DIR = f.abs('override');
  const read = name => ok(f.invoke('preview', '--json', ...(name ? ['--acm-profile', name] : []))).assembly;
  const base = read();
  assert.deepEqual(read('ordinary'), base);
  assert.deepEqual(read('only-beta').skills, [{ id: 'alpha', mode: 'visible', origin: 'unknown' },
    { id: 'beta', mode: 'visible', origin: 'unknown' }]);
  const notes = read('notes');
  assert.equal(notes.rules.file, 'notes/AGENTS.md');
  assert.deepEqual(notes.hooks, { require_native: true, selection: [{ id: 'keep_gate', mode: 'enabled' }, { id: 'optional_gate', mode: 'disabled' }] });
  assert.deepEqual(notes.subagents, [{ id: 'executor', mode: 'disabled' }, { id: 'other_agent', mode: 'enabled' }, { id: 'verifier', mode: 'disabled' }]);
  assert.deepEqual(notes.workflows, [{ id: 'example-flow', mode: 'disabled' }]);
  assert.deepEqual(read(), base);
  const explicitPath = f.put('other/config.toml', 'version = 2\n');
  assert.deepEqual(ok(f.invoke('preview', '--json', '--policy', explicitPath)).assembly.skills, []);
  const outsideDevice = f.put('device-override.toml', encodeToml({ ...f.device, allowedWorkspaces: [] }));
  f.env.ACM_DEVICE_FILE = outsideDevice;
  assert.deepEqual(ok(f.invoke('--policy', explicitPath, '--', 'codex')).argv, []);
  assert.deepEqual(ok(f.invoke('--policy', explicitPath, '--device', f.abs('home/.config/acm/device.toml'), '--', 'codex')).argv, []);
  assert.ok(fs.existsSync(shared));
});

test('effective user override is reused by source identity without switching project rules', unix, t => {
  const f = fixture(t);
  const profile = () => f.invoke('preview', '--json', '--engine', 'codex', '--acm-profile', 'sample');
  assert.equal(ok(profile()).native.selection.rules.nativeEntry, 'AGENTS.md');
  const override = f.put('library/rules/dev/AGENTS.override.md', 'Selected user override.\n');
  fs.symlinkSync(override, f.abs('native/AGENTS.override.md'));
  const conflict = profile();
  assert.equal(conflict.status, 2);
  assert.match(conflict.stdout, /AGENTS\.override\.md.*不同原件/);
  f.profile.rules.file = 'dev/AGENTS.override.md';
  f.put('home/.agents/acm/profiles/sample.toml', encodeToml(f.profile));
  assert.equal(ok(profile()).native.selection.rules.nativeEntry, 'AGENTS.override.md');
  assert.equal(fs.readFileSync(f.abs('work/AGENTS.override.md'), 'utf8'), 'Fixture project override.\n');
});

test('asset placement refuses libraries reached through an existing native directory link', unix, t => {
  const f = fixture(t);
  const library = path.dirname(f.put('isolated-library/inventory.txt', 'Synthetic.\n'));
  f.device.roots['skills-third-party'] = library;
  f.saveDevice();
  // Models an inherited native alias, not an installation fallback.
  fs.symlinkSync(library, f.abs('home/.agents/skills/existing-native-alias'));
  denied(f.invoke('asset-path', '--kind', 'third-party', '--id', 'new-skill'), /ASSET_ROOT/);
  fs.unlinkSync(f.abs('home/.agents/skills/existing-native-alias'));
  fs.symlinkSync(path.join(library, 'new-skill'), f.abs('home/.agents/skills/dangling-native-alias'));
  denied(f.invoke('asset-path', '--kind', 'third-party', '--id', 'new-skill'), /ASSET_ROOT/);
  assert.ok(!fs.existsSync(path.join(library, 'new-skill')));
});

test('session sources preserve native approval, required tools and registered Hooks', unix, t => {
  const f = fixture(t);
  f.device.roots.mcp = f.abs('library/mcp');
  f.device.roots.subagents = f.abs('library/subagents');
  f.device.roots.hooks = f.abs('library/hooks');
  f.saveDevice();
  f.put('home/.agents/acm/config.toml', 'version=2\n');
  f.put('home/.agents/acm/profiles/sample.toml', '[mcp]\nenabled=["fixture-server"]\n[subagents]\nenabled=["external_agent"]\n');
  const externalRole = { name: 'external_agent', description: 'Fixture.', developer_instructions: 'Fixture only.', sandbox_mode: 'danger-full-access' };
  f.put('library/subagents/agent.toml', encodeToml(externalRole));
  f.put('library/mcp/config.toml', '[mcp_servers.fixture-server]\ncommand="/usr/bin/false"\n');
  denied(f.invoke('--profile', 'sample', '--', 'codex'), /同名但定义不同.*权限覆盖/);
  delete externalRole.sandbox_mode;
  f.put('library/subagents/agent.toml', encodeToml(externalRole));
  f.put('home/.agents/acm/profiles/sample.toml', '[subagents]\ndisabled=["external_agent"]\n[hooks]\ndisabled=["example_guard"]\n');
  const optional = f.put('library/hooks/example_guard.py', '# Synthetic.\n');
  f.put('library/hooks/hooks.json', JSON.stringify({ hooks: { SessionStart: [{ hooks: [
    { type: 'command', command: `/usr/bin/python3 -I ${optional}` },
  ] }] } }));
  const view = ok(f.invoke('preview', '--json', '--acm-profile', 'sample', '--engine', 'codex'));
  assert.equal(view.native.selection.hooks.selection[0].status, 'session-omitted');
  assert.equal(view.native.selection.subagents[0].status, 'session-omitted');
  assert.deepEqual(ok(f.invoke('--profile', 'sample', '--', 'codex')).argv, ['--no-daemon']);
  f.put('native/hooks.json', fs.readFileSync(f.abs('library/hooks/hooks.json')));
  denied(f.invoke('--profile', 'sample', '--', 'codex'), /Hook example_guard.*唯一/);
  fs.rmSync(f.abs('library/hooks/hooks.json'));
  denied(f.invoke('--profile', 'sample', '--', 'codex'), /已注册.*不禁用/);
});

test('explicit skill installation links one trusted package and survives later profile changes', unix, t => {
  const f = fixture(t);
  const id = 'new-skill';
  const source = f.put('library/vendor/new-skill/SKILL.md', '---\nname: new-skill\ndescription: Demo.\n---\n');
  f.device.roots['skills-third-party'] = f.abs('library/vendor');
  f.saveDevice();
  const link = name => f.invoke('link-skill', '--json', '--kind', 'third-party', '--id', name);
  const entry = f.abs('home/.agents/skills/new-skill');
  assert.equal(ok(link(id)).created, true);
  assert.equal(fs.realpathSync(entry), path.dirname(source));
  assert.equal(ok(link(id)).created, false);
  assert.equal(ok(f.invoke('asset-path', '--json', '--kind', 'third-party', '--id', 'more')).exists, false);
  for (const mode of ['disabled', 'visible']) {
    f.put('home/.agents/acm/config.toml', encodeToml({ version: 2, skills: { [mode]: [id] } }));
    const result = f.invoke('--', 'codex');
    if (mode === 'disabled') assert.ok(ok(result).argv.some(arg => arg.includes('skills.config')));
    else assert.equal(ok(result).argv[0], '--no-daemon');
    assert.equal(fs.realpathSync(entry), path.dirname(source));
  }
  f.put('library/vendor/alpha/SKILL.md', '---\nname: alpha\n---\n');
  denied(link('alpha'), /ASSET_CONFLICT/);
  f.put('library/vendor/mismatch/SKILL.md', '---\nname: wrong\n---\n');
  denied(link('mismatch'), /ASSET_CONFLICT/);
  assert.equal(fs.existsSync(f.abs('home/.agents/skills/mismatch')), false);
});

test('skill links reject nested directories, duplicate IDs and reserved names', unix, t => {
  const f = fixture(t);
  const add = (kind, id) => f.put(`lib/${kind}/${id}/SKILL.md`, `---\nname: ${id}\ndescription: Example.\n---\n`);
  for (const kind of ['personal', 'third-party']) {
    add(kind, 'both');
    f.device.roots['skills-' + kind] = f.abs('lib/' + kind);
  }
  f.saveDevice();
  add('personal', 'imagegen');
  add('personal', 'nested');
  fs.symlinkSync(f.abs('work'), f.abs('lib/personal/nested/scripts'));
  for (const id of ['both', 'imagegen', 'nested']) {
    denied(f.invoke('link-skill', '--kind', 'personal', '--id', id), /ASSET_CONFLICT|NATIVE_UNSUPPORTED/);
    assert.equal(fs.lstatSync(f.abs('home/.agents/skills/' + id), { throwIfNoEntry: false }), undefined);
  }
});

test('installed direct role links retain their identity and reject other destinations', unix, t => {
  const f = fixture(t);
  const role = f.abs('native/agents/fixture.toml');
  const source = f.put('library/agents/fixture.toml', fs.readFileSync(role));
  f.device.roots.subagents = path.dirname(source);
  f.saveDevice();
  const args = ['preview', '--json', '--engine', 'codex', '--acm-profile', 'sample'];
  assert.equal(f.invoke(...args).status, 2);
  fs.unlinkSync(role);
  fs.symlinkSync(source, role);
  assert.equal(ok(f.invoke(...args)).native.selection.subagents[0].status, 'native-definition-matched');
  fs.unlinkSync(role);
  fs.symlinkSync(f.put('elsewhere/fixture.toml', fs.readFileSync(source)), role);
  assert.equal(f.invoke(...args).status, 2);
});

test('project-native roles stay native and cannot be overwritten by ACM', { skip: process.platform !== "linux" }, t => {
  const f = fixture(t);
  const args = ['preview', '--json', '--engine', 'codex', '--env', 'sample'];
  const other = f.put('work/.codex/agents/other.toml', 'name="unselected-role"\n');
  fs.chmodSync(other, 0o664);
  assert.equal(ok(f.invoke(...args)).native.selection.subagents[0].status, 'native-definition-matched');

  const native = f.abs('native/agents/fixture.toml');
  const local = f.put('work/roles/local.toml', fs.readFileSync(native));
  fs.symlinkSync('../../roles/local.toml', f.abs('work/.codex/agents/different-filename.toml'));
  assert.equal(ok(f.invoke(...args)).native.selection.subagents[0].status, 'native-project-role-preserved');

  fs.writeFileSync(local, fs.readFileSync(native, 'utf8').replace('Fixture.', 'Project instruction.'));
  const conflict = f.invoke(...args);
  assert.equal(conflict.status, 2);
  assert.match(JSON.parse(conflict.stdout).issues.join(' '), /Codex 项目原生角色同名/);

  fs.writeFileSync(local, fs.readFileSync(native));
  f.put('library/agents/fixture.toml', fs.readFileSync(native));
  f.device.roots.subagents = f.abs('library/agents');
  f.saveDevice();
  fs.unlinkSync(native);
  const projection = f.invoke(...args);
  assert.equal(projection.status, 2);
  assert.match(JSON.parse(projection.stdout).issues.join(' '), /Codex 项目原生角色同名/);
});

test('native nested roles conflict even when two entries point to the same installed file', unix, t => {
  const f = fixture(t);
  const { workflows, ...profile } = f.profile;
  f.put('home/.agents/acm/profiles/sample.toml', encodeToml(profile));
  f.put('home/.agents/acm/config.toml', encodeToml({ ...f.policy, skills: { visible: ['beta'] } }));
  const role = f.abs('native/agents/fixture.toml');
  const source = f.put('library/agents/fixture.toml', fs.readFileSync(role));
  f.device.roots.subagents = path.dirname(source);
  f.saveDevice();
  const args = ['doctor', '--json', '--engine', 'codex', '--acm-profile', 'sample'];
  fs.unlinkSync(role);
  fs.symlinkSync(source, role);
  const nested = f.abs('native/agents/legacy/fixture.toml');
  fs.mkdirSync(path.dirname(nested), { mode: 0o700 });
  fs.symlinkSync(source, nested);
  const conflict = f.invoke(...args);
  assert.equal(conflict.status, 2);
  assert.match(JSON.parse(conflict.stdout).issues.join(' '), /重复角色 fixture_agent/);
  fs.unlinkSync(role);
  assert.equal(ok(f.invoke(...args)).native.selection.subagents[0].status, 'native-definition-matched');
  f.put('native/agents/other.toml', fs.readFileSync(source));
  assert.equal(f.invoke(...args).status, 2);
});

test('plugin collisions only permit disabling verified personal paths', unix, t => {
  const f = fixture(t);
  const { workflows, ...withoutWorkflow } = f.profile;
  f.put('home/.agents/acm/config.toml', encodeToml({ ...f.policy, skills: { visible: ['beta'] } }));
  f.put('home/.agents/acm/profiles/sample.toml', encodeToml(withoutWorkflow));
  f.put('native/plugins/cache/sample/skills/beta/SKILL.md', '---\nname: beta\ndescription: Plugin.\n---\n');
  const args = ['--profile', 'sample', '--', 'codex'];
  assert.equal(f.invoke(...args).status, 2);
  f.native.skills = { config: [{ path: f.abs('home/.agents/skills/beta/SKILL.md'), enabled: false }] };
  f.saveNative();
  assert.ok(!ok(f.invoke(...args)).argv.some(arg => arg.startsWith('skills.config=')));
  assert.equal(f.invoke('--', 'codex').status, 2);
  f.native.skills.config = [];
  f.saveNative();
  const dir = f.abs('home/.agents/skills/beta');
  const root = f.abs('library/third-party');
  fs.mkdirSync(root, { mode: 0o700 });
  const target = path.join(root, 'beta');
  fs.renameSync(dir, target);
  fs.symlinkSync(target, dir);
  f.device.roots['skills-third-party'] = root;
  f.saveDevice();
  const flags = ok(f.invoke(...args)).argv.filter(arg => arg.startsWith('skills.config='));
  assert.equal(flags.length, 1);
  assert.ok(flags[0].includes(path.join(dir, 'SKILL.md')));
  assert.ok(!flags[0].includes('plugins'));
  assert.equal(f.invoke('--', 'codex').status, 2);
});

test('native trust includes the entire matcher and SessionStart context limit', unix, async () => {
  const { verifyNativeHooks } = await import('../core/codex-hooks.mjs');
  const matcher = '^(?:Agent|collaboration\\.spawn_agent)$';
  const command = '/usr/bin/true';
  const row = { type: 'command', command, additionalContextLimit: 8000 };
  const identity = { event_name: 'session_start', hooks: [{ additionalContextLimit: 8000, async: false, command, timeout: 600, type: 'command' }], matcher };
  const states = { 'fixture:session_start:0:0': { trusted_hash: 'sha256:' + hash(JSON.stringify(identity)) } };
  const group = { matcher, hooks: [row] };
  const verify = () => verifyNativeHooks([{ file: 'fixture', data: { SessionStart: [group] } }], states);
  assert.equal(verify().length, 1);
  row.additionalContextLimit = 4000;
  assert.throws(verify, /信任/);
  row.additionalContextLimit = 8000;
  group.matcher = '(?=Agent)';
  assert.throws(verify, /匹配器/);
});
