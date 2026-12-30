import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { encodeToml, loadPolicy, resolveSelection } from '../core/config.mjs';
import { prepareCodexNative } from '../core/native-verify.mjs';
import { engines } from '../core/config.mjs';
import { adapters } from '../core/adapters.mjs';
import { compareEnginePlans } from '../core/engine-consistency.mjs';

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
  const selected = ok(f.invoke('preview', '--json', '--env', 'sample'));
  assert.deepEqual(selected.assembly.skills, [{ id: 'alpha', mode: 'visible', origin: 'unknown' },
    { id: 'beta', mode: 'disabled', origin: 'unknown' }]);
  assert.equal(selected.assembly.hooks.require_native, true);
  assert.equal(selected.executionAllowed, false);
  const v2 = ['--env', 'sample', '--engine', 'codex', '--', '-p', 'dev'];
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
  assert.deepEqual(ok(f.invoke('--env', 'sample', '--expect', view.digest, '--', 'codex', ...raw)).argv.slice(-raw.length), raw);
  f.put('home/.agents/acm/config.toml', encodeToml({ ...f.policy, skills: { visible: ['beta'] } }));
  const { workflows, ...withoutWorkflow } = f.profile;
  f.put('home/.agents/acm/profiles/sample.toml', encodeToml(withoutWorkflow));
  const nativeProject = 'model = "project-native-model"\n[features]\nplugins = true\n';
  const projectConfig = f.put('work/.codex/config.toml', nativeProject);
  const supported = ok(f.invoke('preview', '--json', ...v2));
  assert.ok(supported.pollution.some(row => row.path === projectConfig && row.blocked === false &&
    row.reason === '项目含原生 Codex 配置'));
  assert.deepEqual(supported.issues, []);
  const ran = ok(f.invoke('--env', 'sample', '--expect', supported.digest, '--', 'codex', ...raw));
  assert.deepEqual(ran.argv.slice(-raw.length), raw);
  assert.deepEqual(ran.argv.slice(0, 3), ['--no-daemon', '-c', `developer_instructions=${JSON.stringify(f.instruction)}`]);
  assert.ok(!ran.argv.includes('mcp_servers.fixture-server.required=true'));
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
  assert.ok(!fs.readdirSync(f.abs('.')).some(name => name.startsWith('acm-sessions-v1-')));
  f.put('home/.agents/skills/beta/SKILL.md', '---\nname: beta\ndescription: Updated.\n---\nNew content.\n');
  assert.deepEqual(ok(f.invoke('--env', 'sample', '--expect', supported.digest, '--', 'codex', ...raw)).argv.slice(-raw.length), raw);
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
  const missing = f.invoke('doctor', '--engine', 'codex', '--env', 'sample', '--json');
  assert.equal(missing.status, 2);
  assert.match(JSON.parse(missing.stdout).issues.join(), /MCP fixture-server.*unavailable/);
  assert.ok(!ok(f.invoke('--env', 'sample', '--', 'codex')).argv.includes('mcp_servers.fixture-server.required=true'));
});

test('doctor compares each registered adapter and distinguishes a planned native source from a gap', unix, t => {
  const f = fixture(t);
  assert.deepEqual([...engines].sort(), Object.keys(adapters).sort());
  const result = f.invoke('doctor', '--all-engines', '--env', 'sample', '--json');
  assert.equal(result.status, 2, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.engines, engines);
  assert.equal(report.evidence, 'planned-only');
  const role = report.capabilities.find(row => row.id === 'fixture_agent');
  assert.equal(role.engines.codex.status, 'native-definition-matched');
  for (const engine of engines.filter(name => name !== 'codex')) {
    assert.equal(role.engines[engine].result, 'gap');
  }
  assert.match(role.engines.pi.reason, /trusted ACM role library/);
  const extra = compareEnginePlans({ subagents: [{ id: 'role', mode: 'enabled' }] }, {
    source: { subagents: [{ id: 'role', status: 'native-project-role-preserved' }] },
    added: { subagents: [{ id: 'role', status: 'native-project-role-preserved', nativeTrust: 'locally-untrusted' }] },
  });
  assert.equal(extra.capabilities[0].engines.source.result, 'native-evidence-needed');
  assert.equal(extra.gaps[0].engine, 'added');
  assert.equal(extra.gaps[0].result, 'gap');
});

test('preview lists inherited Skill purposes without changing plans or native launch', unix, t => {
  const f = fixture(t);
  const root = 'home/.agents/acm/';
  const project = { include: ['sample'], skills: { disabled: ['alpha'] } };
  f.put(root + 'profiles/project.toml', encodeToml(project));
  f.put('native/skills/.system/sample-official/SKILL.md', '---\nname: sample-official\ndescription: >-\n  Built-in summary.\n---\nBody.\n');
  f.native.plugins = { 'sample@fixtures': { enabled: true } };
  f.saveNative();
  f.put('native/plugins/cache/fixtures/sample/1/.codex-plugin/plugin.json', '{"name":"sample"}');
  f.put('native/plugins/cache/fixtures/sample/1/skills/format/SKILL.md', '---\nname: format\ndescription: Format text.\n---\nHidden body.\n');
  const native = ['--engine', 'codex', '--env', 'sample'];
  const launch = ['--env', 'sample', '--', 'codex', 'Synthetic prompt'];
  const before = ok(f.invoke('preview', ...native, '--json'));
  const argv = ok(f.invoke(...launch)).argv;
  const human = (...args) => {
    const result = f.invoke(...args);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return result.stdout;
  };
  assert.match(human('preview', ...native), /alpha +Auto +Fixture skill\./);
  assert.match(human('preview', ...native), /Hooks +Selected 0 +Managed 0\nNative Hooks +Required\nRegistrations +Verified 1/);
  assert.match(human('preview', ...native), /^native +SessionStart 1\.1 +registered +No description available$/m);

  f.policy.skills.descriptions = { alpha: '公共用途。', beta: '另一个用途。', 'doc-only': 'Unselected.' };
  f.policy.mcp.descriptions = { 'fixture-server': 'Search fixture records.' };
  f.profile.skills.descriptions = { alpha: '继承层用途。', beta: ' ' };
  f.profile.mcp = { descriptions: { 'Fixture-server': '查询 fixture records 与事件。' } };
  project.skills.descriptions = { beta: '项目用途。' };
  f.put(root + 'config.toml', encodeToml(f.policy));
  f.put(root + 'profiles/sample.toml', encodeToml(f.profile));
  f.put(root + 'profiles/project.toml', encodeToml(project));
  assert.deepEqual(ok(f.invoke('preview', ...native, '--skills', '--json')), before);
  assert.deepEqual(ok(f.invoke(...launch)).argv, argv);
  const nativePreview = human('preview', ...native);
  assert.match(nativePreview, /alpha +Auto +继承层用途。/);
  assert.match(nativePreview, /beta +- +另一个用途。/);
  assert.match(nativePreview, /sample-official +Auto +Built-in summary\./);
  assert.match(nativePreview, /sample:format +Auto +Format text\./);
  assert.match(nativePreview, /^Type +Source +Scope +Path$/m);
  assert.match(nativePreview, /^Rules +ACM +sample +\//m);
  assert.match(nativePreview, /^Rules +Native +project +\//m);
  assert.match(nativePreview, /^Instructions +ACM +sample +\//m);
  assert.doesNotMatch(nativePreview, /Native path matched|Session delivery planned/);
  const rules = f.abs('library/rules/dev/AGENTS.md');
  const nativeRule = f.abs('native/AGENTS.md');
  const projectRule = f.abs('work/AGENTS.override.md');
  const instructions = f.abs('library/notes/sample.md');
  for (const file of [rules, projectRule, instructions]) {
    assert.equal(nativePreview.split(file).length, 2);
  }
  assert.ok(!nativePreview.includes(nativeRule));
  assert.ok(nativePreview.indexOf(rules) < nativePreview.indexOf(projectRule));
  assert.doesNotMatch(nativePreview, /^    .*\/work\/AGENTS\.md$/m);
  assert.match(nativePreview, /^native +fixture-server +enabled +查询 fixture records 与事件。$/m);
  assert.doesNotMatch(nativePreview, /Hidden body|doc-only|\/usr\/bin\/true|Fixture independent developer text/);
  const verbose = human('preview', ...native, '--verbose');
  assert.match(verbose, /^Rules\n  ACM \/ sample +Native path matched$/m);
  assert.match(verbose, /^Instructions\n  ACM \/ sample +Session delivery planned$/m);
  assert.ok(verbose.includes(nativeRule));
  assert.deepEqual(ok(f.invoke('preview', ...native, '--json', '--verbose')), before);
  const common = human('preview');
  assert.match(common, /alpha +Auto +公共用途。/);
  assert.match(common, /^common +fixture-server +enabled +Search fixture records\.$/m);
  const named = human('preview', '--env', 'project');
  assert.match(named, /alpha +- +继承层用途。/);
  assert.match(named, /beta +- +项目用途。/);
  assert.match(human('desc', 'project', '--skills'), /项目用途。/);

  const ids = Array.from({ length: 40 }, (_, index) => `notebook-${String(index).padStart(2, '0')}`);
  f.put(root + 'profiles/notebook.toml', encodeToml({ skills: { explicit: ids } }));
  f.put('work/.env', 'ACM_ENVS=notebook\n');
  const notebook = human('preview');
  assert.match(notebook, /^Env +notebook\b/);
  assert.equal(notebook.match(/notebook-\d+ +Manual +No description available/g)?.length, ids.length);
  assert.equal(human('preview', '--skills'), notebook);
});

test('text preview resolves only effective guidance and distinguishes missing or rejected paths', unix, t => {
  const f = fixture(t);
  const rulesRoot = 'home/long directory with spaces/配置与工程约束';
  const inherited = 'inherited/AGENTS.md';
  const original = f.put(`${rulesRoot}/${inherited}`, 'Inherited project rules.\n');
  f.device.roots.rules = f.abs(rulesRoot);
  f.saveDevice();
  const root = 'home/.agents/acm/';
  f.put(root + 'config.toml', encodeToml({ ...f.policy, rules: { file: 'dev/AGENTS.md' } }));
  f.put(root + 'profiles/base-guide.toml', encodeToml({ rules: { file: inherited } }));
  f.put(root + 'profiles/guide.toml', encodeToml({ include: ['base-guide'], instructions: { file: 'missing.md' } }));
  const result = f.invoke('preview', '--env', 'guide');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^Rules +ACM +base-guide +~\//m);
  assert.match(result.stdout, /Engine +Unspecified/);
  assert.ok(result.stdout.includes(`~/${path.relative(f.home, original)}`));
  assert.ok(!result.stdout.includes(original));
  assert.ok(!result.stdout.includes(f.abs('library/rules/dev/AGENTS.md')));
  assert.match(result.stdout, /^Issues +1\n  Instructions \(ACM guide\) +Source missing +\//m);
  assert.ok(result.stdout.includes(f.abs('library/notes/missing.md')));
  fs.symlinkSync(f.abs('library/notes/sample.md'), f.abs('library/notes/missing.md'));
  const redirected = f.invoke('preview', '--env', 'guide');
  assert.match(redirected.stdout, /^Issues +1\n  Instructions \(ACM guide\) +Source unverified +\//m);
  assert.ok(!redirected.stdout.includes(f.abs('library/notes/sample.md')));
  const outside = f.put(`home-other/${inherited}`, 'A rule outside HOME.\n');
  f.device.roots.rules = f.abs('home-other');
  f.saveDevice();
  assert.ok(f.invoke('preview', '--env', 'guide').stdout.includes(outside));
});

test('preview reports conflicting rules and groups repeated native entries by their resolved path', unix, t => {
  const f = fixture(t);
  const args = ['preview', '--env', 'sample', 'codex'];
  const rules = f.abs('library/rules/dev/AGENTS.md');
  const override = f.abs('work/AGENTS.override.md');
  fs.unlinkSync(override);
  fs.symlinkSync(rules, override);
  const repeated = f.invoke(...args);
  assert.equal(repeated.status, 0, repeated.stderr);
  assert.equal(repeated.stdout.split(rules).length, 2);
  assert.ok(!repeated.stdout.includes(override));
  assert.match(repeated.stdout, /同一整份规则在多个原生入口重复出现/);
  const verbose = f.invoke(...args, '--verbose');
  assert.equal(verbose.status, 0, verbose.stderr);
  assert.ok(verbose.stdout.includes(override));
  assert.match(verbose.stdout, /Native entries +2/);
  fs.unlinkSync(override);
  const mismatch = f.put('native/AGENTS.override.md', 'A different native rule.\n');
  const conflict = f.invoke(...args);
  assert.equal(conflict.status, 0, conflict.stderr);
  assert.ok(conflict.stdout.includes(mismatch) && conflict.stdout.includes(rules));
  assert.match(conflict.stdout, /^Rules +Native +user +\//m);
  assert.match(conflict.stdout, /指向不同原件/);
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

  const configFile = 'home/profiles/notebook/config.toml';
  const profileFile = 'home/.agents/acm/profiles/sample.toml';
  const nativeConfig = encodeToml({ skills: { config: [{ path: f.abs('home/.agents/skills/alpha/SKILL.md'), enabled: false }] } });
  f.put(configFile, nativeConfig);
  f.put(profileFile, encodeToml({ rules: f.profile.rules, instructions: f.profile.instructions, skills: { visible: ['alpha', 'beta'] } }));
  const guide = path.join(nativeState, 'AGENTS.md');
  const missingTarget = f.abs('removed/generated/AGENTS.md');
  fs.symlinkSync(missingTarget, guide);
  const partial = ok(f.invoke('preview', '--entry', 'codex-alt', '--porcelain=v1'));
  for (const warning of [/原生规则文件缺失\/失效/, /独立指令.*原生发现不可核对/, /技能 alpha：Skill 被原生禁用/]) {
    assert.match(partial.issues.join('\n'), warning);
  }
  assert.deepEqual(partial.native.selection.skills.map(({ id, status }) => [id, status]), [
    ['alpha', 'skipped'], ['beta', 'native-skill-matched'], ['sample-official', 'native-skill-matched'],
  ]);
  const partialRun = ok(f.invoke('--', 'codex-alt', '--yolo', '--version'));
  assert.deepEqual(partialRun.argv, ['--yolo', '--version']);
  assert.equal(fs.readlinkSync(guide), missingTarget);
  assert.equal(fs.readFileSync(path.join(nativeState, 'config.toml'), 'utf8'), nativeConfig);

  f.put(configFile, 'invalid = [\n');
  const unparsed = ok(f.invoke('preview', '--entry', 'codex-alt', '--porcelain=v1'));
  assert.match(unparsed.issues.join('\n'), /Codex 配置仅支持可验证/);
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
  const plan = (entryProfile, entryRoot = true) => prepareCodexNative(work, { ambient, home, profile: 'doc', entrySetsProfile: entryProfile, entrySetsRoot: entryRoot });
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
  assert.deepEqual(ok(f.invoke('preview', '--json', '--env', 'renamed')).assembly, { ...withoutEngine.assembly,
    skills: withoutEngine.assembly.skills.map(row => ({ ...row, origin: 'unknown' })) });
  f.device.acmProfiles.renamed = [f.work];
  f.saveDevice();
  if (process.platform === 'linux') {
    const preview = ok(f.invoke('preview', '--json', '--env', 'renamed', '--engine', 'pi'));
    assert.equal(preview.env, 'renamed');
    assert.equal(preview.instructions.status, 'session-append');
    assert.equal(preview.nativeHookDiscovery, 'preserved');
    assert.deepEqual(preview.unsupported.workflows, [{ id: 'example-flow', mode: 'explicit' }]);
  } else denied(f.invoke('--env', 'renamed', '--', 'pi'), /暂无 version = 2 装配适配/);
});

test('v2 diff compares saved TOML selections independently of generated files', unix, t => {
  const f = fixture(t);
  const engine = ['--engine', 'codex'];
  const named = [...engine, '--env', 'sample'];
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

test('missing or ambiguous native capabilities appear in preview and are skipped on launch', unix, t => {
  const f = fixture(t);
  const launch = (...args) => f.invoke('--env', 'sample', '--', 'codex', ...args);
  const report = issue => {
    assert.match(ok(f.invoke('preview', '--json', '--env', 'sample', '--engine', 'codex')).issues.join(' '), issue);
    assert.equal(ok(launch('--', 'fixture')).argv.at(-1), 'fixture');
  };
  const profile = f.abs('home/.agents/acm/profiles/sample.toml');
  fs.copyFileSync(profile, f.abs('home/.agents/acm/profiles/copy.toml'));
  assert.equal(ok(f.invoke('--env', 'copy', '--', 'codex')).cwd, f.work);
  f.put('home/.agents/acm/profiles/collision.toml', '[skills]\nvisible=["alpha"]\nexplicit=["alpha"]\n');
  assert.equal(ok(f.invoke('preview', '--json', '--env', 'collision')).assembly.skills[0].mode, 'explicit');
  const file = f.abs('library/notes/sample.md');
  fs.renameSync(file, file + '.old');
  report(/独立|instructions\.file/);
  fs.renameSync(file + '.old', file);
  f.put('library/notes/sample.md', 'Unapproved update.\n');
  report(/内容批准/);
  f.put('library/notes/sample.md', f.instruction);
  f.put('native/dev.config.toml', 'developer_instructions="Conflicting native text"\n');
  const native = ok(f.invoke('preview', '--json', '--env', 'sample', '--engine', 'codex', '--', '-p', 'dev'));
  assert.deepEqual(native.nativeArguments.sources, [{ option: '-p', kind: 'profile', value: 'dev' }]);
  assert.equal(native.native.selection.instructions.status, 'session-instructions');
  assert.deepEqual(ok(launch('-p', 'dev')).argv.slice(-2), ['-p', 'dev']);
  const projectSkill = f.put('work/.agents/skills/alpha/SKILL.md', '---\nname: alpha\ndescription: Duplicate.\n---\n');
  report(/同名/);
  fs.rmSync(projectSkill);
  f.put('native/AGENTS.override.md', 'Other user rule.\n');
  report(/AGENTS\.override\.md.*不同原件/);
  fs.rmSync(f.abs('native/AGENTS.override.md'));
  delete f.native.mcp_servers['fixture-server'];
  f.saveNative();
  report(/MCP fixture-server/);
  f.native.mcp_servers['fixture-server'] = { command: '/usr/bin/true' };
  f.saveNative();
  f.hooks.SessionStart[0].hooks[0].command = '/usr/bin/false';
  f.put('native/hooks.json', JSON.stringify({ hooks: f.hooks }));
  report(/当前定义的信任/);

  if (process.platform === 'linux') {
    const preview = ok(f.invoke('preview', '--json', '--env', 'sample', '--engine', 'pi'));
    assert.equal(preview.nativeHookDiscovery, 'preserved');
    assert.match(preview.issues.join(' '), /fixture-server/);
    assert.deepEqual(preview.unsupported.mcp, [{ id: 'fixture-server', mode: 'enabled' }]);
  }
});

test('an exact native pointer to a portable environment rule is still not session projection', unix, t => {
  const f = fixture(t);
  const candidate = f.put('library/rules/AGENTS.sample.md', 'Portable environment rule.\n');
  fs.unlinkSync(f.abs('native/AGENTS.md'));
  fs.symlinkSync(candidate, f.abs('native/AGENTS.md'));
  f.put('home/.agents/acm/config.toml', 'version = 2\n');
  f.put('home/.agents/acm/profiles/sample.toml', '[rules]\nfile = "AGENTS.sample.md"\n');
  assert.equal(ok(f.invoke('preview', '--json', '--env', 'sample', '--engine', 'codex')).native.selection.rules.status, 'native-file-matched');
  assert.match(ok(f.invoke('preview', '--json', '--env', 'sample', '--engine', 'codex')).issues.join(), /projection has not been verified/);
  assert.equal(ok(f.invoke('--env', 'sample', '--', 'codex')).cwd, f.work);
});

test('a Git linked checkout retains its native sources and launches from the selected cwd', { skip: process.platform !== 'linux' }, t => {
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
  assert.equal(ok(f.invoke('--env', 'sample', '--', 'codex')).cwd, f.work);
  assert.deepEqual(fs.readFileSync(f.abs('native/config.toml')), native);
});

test('Linux reuses matching already-discovered standard Skills independently of engine version', { skip: process.platform !== 'linux' }, t => {
  const f = fixture(t);
  const { workflows, ...profile } = f.profile;
  const launch = () => f.invoke('--env', 'sample', '--', 'codex', '-p', 'dev');
  const stub = f.abs('stub.mjs');
  const source = fs.readFileSync(stub, 'utf8');
  f.put('home/.agents/acm/profiles/sample.toml', encodeToml({ ...profile, skills: { disabled: ['beta'], explicit: ['alpha'] } }));
  assert.match(ok(f.invoke('preview', '--json', '--env', 'sample', '--engine', 'codex')).issues.join(), /Skill 原生调用方式与请求不一致/);
  assert.equal(ok(launch()).cwd, f.work);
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
  assert.match(ok(f.invoke('preview', '--json', '--env', 'sample', '--engine', 'codex')).issues.join(), /Skill 被原生禁用/);
  assert.ok(ok(launch()).argv.every(arg => !arg.includes('enabled=true')));
});

test('Codex preserves ordered named and path rules without re-enabling blocked library Skills', { skip: process.platform !== 'linux' }, t => {
  const f = fixture(t);
  const beta = f.abs('home/.agents/skills/beta/SKILL.md');
  const alpha = f.abs('home/.agents/skills/alpha/SKILL.md');
  f.put('native/skills/.system/stock-fixture/SKILL.md', '---\nname: stock-fixture\ndescription: Stock fixture.\n---\n');
  f.put('library/third-party/not-installed/SKILL.md', '---\nname: not-installed\ndescription: Library fixture.\n---\n');
  f.device.roots['skills-third-party'] = f.abs('library/third-party');
  f.saveDevice();
  f.put('home/.agents/acm/config.toml', encodeToml({ version: 2,
    skills: { visible: ['alpha', 'not-installed'], disabled: ['beta'] } }));
  const rules = [{ name: 'alpha', enabled: false }, { path: alpha, enabled: true },
    { name: 'not-installed', enabled: false }];
  const metadata = () => ok(f.invoke('preview', '--json', '--engine', 'codex'));
  const launch = () => ok(f.invoke('--', 'codex', '--help'));
  f.native.skills = { bundled: { enabled: false }, config: rules };
  const config = f.saveNative();
  const before = fs.readFileSync(config);
  assert.equal(metadata().native.selection.skills.find(row => row.id === 'alpha').status, 'native-skill-matched');
  assert.equal(metadata().native.selection.skills.find(row => row.id === 'not-installed').status, 'skipped');
  assert.equal(metadata().native.selection.assemblySize.skills.byOrigin.official, undefined);
  assert.equal(launch().argv.find(a => a.startsWith('skills.config=')),
    `skills.config=[{name="alpha",enabled=false},{path="${alpha}",enabled=true},{name="not-installed",enabled=false},{path="${beta}",enabled=false}]`);
  assert.deepEqual(fs.readFileSync(config), before);
  rules.push({ name: 'alpha', enabled: false });
  f.saveNative();
  assert.equal(metadata().native.selection.skills.find(row => row.id === 'alpha').status, 'skipped');
  assert.match(launch().argv.find(a => a.startsWith('skills.config=')), /enabled=true.*name="alpha",enabled=false/);
});

test('Codex bypass never hides a native Skill whose staged replacement is skipped', { skip: process.platform !== 'linux' }, t => {
  const f = fixture(t);
  const alpha = f.abs('home/.agents/skills/alpha/SKILL.md');
  const beta = f.abs('home/.agents/skills/beta/SKILL.md');
  f.put('library/third-party/alpha/SKILL.md', fs.readFileSync(alpha));
  f.device.roots['skills-third-party'] = f.abs('library/third-party');
  f.saveDevice();
  f.put('home/.agents/acm/config.toml', encodeToml({ version: 2, skills: { explicit: ['alpha'], disabled: ['beta'] } }));
  const view = ok(f.invoke('preview', '--json', '--engine', 'codex'));
  assert.equal(view.native.selection.skills.find(row => row.id === 'alpha').status, 'session-addition');
  for (const argv of [['--version'], ['mcp', 'list'], ['--profile', 'other', '--help'], ['--remote', 'unix:///unused']]) {
    // The fixture stub treats --version in the first argument as a version probe.
    const launch = ok(f.invoke('--', 'codex', ...argv));
    assert.equal(launch.argv.find(a => a.startsWith('skills.config=')), `skills.config=[{path="${beta}",enabled=false}]`);
    assert.deepEqual(launch.argv.slice(-argv.length), argv);
  }
  f.put('home/.agents/acm/config.toml', encodeToml({ version: 2, skills: { explicit: ['alpha'] } }));
  assert.deepEqual(ok(f.invoke('--', 'codex', 'mcp', 'list')).argv, ['mcp', 'list']);
});

test('symlinked ACM config is readable and CLI install/remove is scoped to the current HOME', unix, t => {
  const f = fixture(t);
  const logical = f.abs('home/.agents/acm'), truth = f.abs('library/acm');
  fs.renameSync(logical, truth);
  fs.symlinkSync(truth, logical);
  assert.ok(ok(f.invoke('preview', '--json')).assembly.skills.length);
  assert.equal(ok(f.invoke('--env', 'sample', '--', 'codex')).cwd, f.work);
  const { workflows, ...withoutWorkflow } = f.profile;
  f.put('library/acm/config.toml', encodeToml({ ...f.policy, skills: { visible: ['beta'] } }));
  f.put('library/acm/profiles/sample.toml', encodeToml(withoutWorkflow));
  assert.ok(ok(f.invoke('--env', 'sample', '--', 'codex')).argv.length);
  const actual = f.abs('library/acm/profiles/sample.toml');
  fs.renameSync(actual, actual + '.bak');
  fs.symlinkSync(actual + '.bak', actual);
  assert.equal(ok(f.invoke('preview', '--json', '--env', 'sample')).context.env, 'sample');
  fs.unlinkSync(logical);
  fs.symlinkSync(f.work, logical);
  assert.deepEqual(ok(f.invoke('preview', '--json')).assembly.skills, []);
  denied(f.invoke('preview', '--json', '--env', 'sample'), /ACM_PROFILE_SOURCE/);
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

test('Linux Skill preview distinguishes standard aliases from conflicting packages', { skip: process.platform !== 'linux' }, t => {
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
  const preview = () => ok(f.invoke('preview', '--json', '--engine', 'codex'));
  const selection = () => preview().native.selection.skills;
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
  assert.ok(!preview().issues.some(issue => issue.includes('可信技能库原件不一致')));
  f.put('library/elsewhere/alpha/references/other.md', 'Different package contents.\n');
  const mismatch = preview();
  assert.equal(mismatch.native.selection.skills.find(({ id }) => id === 'alpha').status, 'skipped');
  assert.match(mismatch.issues.join(), /可信技能库原件不一致/);
  assert.equal(ok(f.invoke('--', 'codex')).cwd, f.work);
});

test('third-party library Skills stay outside permanent discovery and preview reports per-session availability', unix, t => {
  const f = fixture(t);
  const root = f.abs('library/third-party');
  fs.mkdirSync(root, { mode: 0o700 });
  f.device.roots['skills-third-party'] = root;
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
  assert.deepEqual(ok(f.invoke('preview', '--json', '--env', 'foo')).assembly.skills, [{ id: 'unseen', mode: 'visible', origin: 'unknown' }]);
  const live = ok(f.invoke('preview', '--json', '--env', 'foo', '--engine', 'codex'));
  const linux = process.platform === 'linux';
  assert.deepEqual(live.native.selection.skills[0], {
    id: 'unseen', mode: 'visible', origin: 'third-party', asset: 'third-party',
    ...(linux ? { status: 'session-addition' } : { status: 'skipped', nativeDiscovery: 'missing' }),
  });
  if (!linux) assert.match(live.issues.join(), /ID 已解析到可信技能库/);
  assert.equal(ok(f.invoke('--env', 'foo', '--', 'codex', 'features')).argv.at(-1), 'features');
  assert.deepEqual(ok(f.invoke('--', 'codex')).argv, []);
  assert.deepEqual(ok(f.invoke('--env', 'bar', '--', 'codex')).argv, []);
  assert.ok(!fs.existsSync(f.abs('home/.agents/skills/unseen')));
  fs.symlinkSync(f.work, path.join(root, 'escape'));
  denied(f.invoke('asset-path', '--kind', 'third-party', '--id', 'escape'), /CONFIG_TRUST/);
  denied(f.invoke('asset-path', '--kind', 'third-party', '--id', '../work'), /技能 ID/);
  f.device.roots['skills-third-party'] = f.work;
  f.saveDevice();
  fs.chmodSync(f.work, 0o700);
  assert.equal(ok(f.invoke('asset-path', '--json', '--kind', 'third-party', '--id', 'unseen')).root, f.work);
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
  const read = name => ok(f.invoke('preview', '--json', ...(name ? ['--env', name] : []))).assembly;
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
  const profile = () => f.invoke('preview', '--json', '--engine', 'codex', '--env', 'sample');
  assert.equal(ok(profile()).native.selection.rules.nativeEntry, 'AGENTS.md');
  const override = f.put('library/rules/dev/AGENTS.override.md', 'Selected user override.\n');
  fs.symlinkSync(override, f.abs('native/AGENTS.override.md'));
  const conflict = profile();
  assert.equal(conflict.status, 0);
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

test('asset placement protects an external program’s state from library writes', unix, t => {
  const f = fixture(t);
  f.env.DSH_HOME = f.abs('external-state');
  const library = path.dirname(f.put('external-state/skills/inventory.txt', 'Synthetic.\n'));
  f.device.roots['skills-third-party'] = library;
  f.saveDevice();
  denied(f.invoke('asset-path', '--kind', 'third-party', '--id', 'new-skill'), /ASSET_ROOT/);
  assert.deepEqual(fs.readdirSync(library), ['inventory.txt']);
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
  assert.match(ok(f.invoke('preview', '--json', '--env', 'sample', '--engine', 'codex')).issues.join(), /同名但定义不同.*权限覆盖/);
  assert.deepEqual(ok(f.invoke('--env', 'sample', '--', 'codex')).argv, []);
  delete externalRole.sandbox_mode;
  f.put('library/subagents/agent.toml', encodeToml(externalRole));
  f.put('home/.agents/acm/profiles/sample.toml', '[subagents]\ndisabled=["external_agent"]\n[hooks]\ndisabled=["example_guard"]\n');
  const optional = f.put('library/hooks/example_guard.py', '# Synthetic.\n');
  f.put('library/hooks/hooks.json', JSON.stringify({ hooks: { SessionStart: [{ hooks: [
    { type: 'command', command: `/usr/bin/python3 -I ${optional}` },
  ] }] } }));
  const view = ok(f.invoke('preview', '--json', '--env', 'sample', '--engine', 'codex'));
  assert.equal(view.native.selection.hooks.selection[0].status, 'session-omitted');
  assert.equal(view.native.selection.subagents[0].status, 'session-omitted');
  assert.deepEqual(ok(f.invoke('--env', 'sample', '--', 'codex')).argv, []);
  f.put('native/hooks.json', fs.readFileSync(f.abs('library/hooks/hooks.json')));
  assert.match(ok(f.invoke('preview', '--json', '--env', 'sample', '--engine', 'codex')).issues.join(), /Hook example_guard.*唯一/);
  fs.rmSync(f.abs('library/hooks/hooks.json'));
  assert.match(ok(f.invoke('preview', '--json', '--env', 'sample', '--engine', 'codex')).issues.join(), /已注册.*不禁用/);
});

test('identical legacy and managed Codex slots are delivered once across environment switches', { skip: process.platform !== 'linux' }, t => {
  const f = fixture(t);
  f.put('stub.mjs', `if (process.argv[2] === '--version') console.log('codex-cli 0.180.0');
    else console.log(JSON.stringify(process.argv.slice(2)));`);
  const file = f.put('library/hooks/session_gate.py', '# Fixture.\n');
  const other = f.put('library/hooks/other_gate.py', '# Fixture.\n');
  const handler = script => ({ type: 'command', command: `/usr/bin/python3 -I ${script}` });
  const state = f.native.hooks.state;
  const identity = { event_name: 'user_prompt_submit', hooks: [{ async: false, command: handler(file).command, timeout: 600, type: 'command' }] };
  state['/<session-flags>/config.toml:user_prompt_submit:0:0'] = { trusted_hash: 'sha256:' + hash(JSON.stringify(identity)) };
  f.saveNative();
  f.device.roots.hooks = f.abs('library/hooks');
  f.saveDevice();
  f.put('library/hooks/hooks.json', JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [handler(file)] }] } }));
  f.put('library/hooks/managed/codex.json', JSON.stringify({ version: 1, files: { 'session_gate.py': hash('# Fixture.\n') },
    groups: { UserPromptSubmit: [{ id: 'session-policy', hooks: [handler(file)] }] } }));
  f.put('home/.agents/acm/config.toml', 'version=2\n[hooks]\nrequired=["session_gate"]\n[hooks.managed]\ncodex=["session-policy"]\n');
  f.put('home/.agents/acm/profiles/off.toml', '[hooks]\ndisabled=["session_gate"]\n[hooks.managed]\ncodex=[]\n');
  const launch = (...flags) => f.invoke(...flags, '--', 'codex');
  const hookArgs = argv => argv.filter(arg => arg.startsWith('hooks.UserPromptSubmit='));
  const first = ok(launch());
  assert.equal(hookArgs(first).length, 1);
  assert.ok(hookArgs(first)[0].includes(file));
  assert.deepEqual(hookArgs(ok(launch('--env', 'off'))), []);
  assert.deepEqual(ok(launch()), first);

  // Keep the other legacy claim independently trusted in a different event slot.
  const otherCommand = handler(other);
  const otherIdentity = { event_name: 'session_start', hooks: [{ async: false, command: otherCommand.command, timeout: 600, type: 'command' }] };
  state['/<session-flags>/config.toml:session_start:0:0'] = { trusted_hash: 'sha256:' + hash(JSON.stringify(otherIdentity)) };
  f.saveNative();
  f.put('library/hooks/hooks.json', JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [handler(file)] }], SessionStart: [{ hooks: [otherCommand] }] } }));
  f.put('home/.agents/acm/config.toml', 'version=2\n[hooks]\nrequired=["session_gate","other_gate"]\n[hooks.managed]\ncodex=["session-policy"]\n');
  denied(launch(), /Legacy and managed Codex Hook projection/);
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
    else assert.deepEqual(ok(result).argv, []);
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
  const args = ['preview', '--json', '--engine', 'codex', '--env', 'sample'];
  assert.ok(ok(f.invoke(...args)).issues.length);
  fs.unlinkSync(role);
  fs.symlinkSync(source, role);
  assert.equal(ok(f.invoke(...args)).native.selection.subagents[0].status, 'native-definition-matched');
  fs.unlinkSync(role);
  fs.symlinkSync(f.put('elsewhere/fixture.toml', fs.readFileSync(source)), role);
  assert.ok(ok(f.invoke(...args)).issues.length);
});

test('project-native roles stay native and cannot be overwritten by ACM', { skip: process.platform !== "linux" }, t => {
  const f = fixture(t);
  const args = ['preview', '--json', '--engine', 'codex', '--env', 'sample'];
  const other = f.put('work/.codex/agents/other.toml', 'name="unselected-role"\n');
  fs.chmodSync(other, 0o664);
  assert.equal(ok(f.invoke(...args)).native.selection.subagents[0].status, 'native-definition-matched');

  const native = f.abs('native/agents/fixture.toml');
  const local = f.put('work/roles/local.toml', fs.readFileSync(native));
  const projectEntry = f.abs('work/.codex/agents/different-filename.toml');
  fs.symlinkSync('../../roles/local.toml', projectEntry);
  assert.equal(ok(f.invoke(...args)).native.selection.subagents[0].status, 'native-project-role-preserved');
  const preserved = f.invoke('doctor', ...args.slice(1));
  assert.deepEqual(JSON.parse(preserved.stdout).nativeSources, [{
    kind: 'subagent', id: 'fixture_agent', sources: [{ scope: 'user', file: native }, { scope: 'project', file: projectEntry }],
  }]);

  fs.writeFileSync(local, fs.readFileSync(native, 'utf8').replace('Fixture.', 'Project instruction.'));
  const conflict = f.invoke(...args);
  assert.equal(conflict.status, 0);
  assert.match(JSON.parse(conflict.stdout).issues.join(' '), /Codex 项目原生角色同名/);

  fs.writeFileSync(local, fs.readFileSync(native));
  const source = f.put('library/agents/fixture.toml', fs.readFileSync(native));
  f.device.roots.subagents = f.abs('library/agents');
  f.saveDevice();
  fs.unlinkSync(native);
  assert.equal(ok(f.invoke(...args)).native.selection.subagents[0].status, 'native-project-role-preserved');
  fs.writeFileSync(local, fs.readFileSync(source, 'utf8').replace('Fixture.', 'Other instructions.'));
  assert.match(ok(f.invoke(...args)).issues.join(' '), /Codex 项目原生角色同名/);
});

test('selected Linux roles reference the full reviewed file only for that session', { skip: process.platform !== 'linux' }, t => {
  const f = fixture(t);
  const role = f.abs('native/agents/fixture.toml');
  const original = fs.readFileSync(role, 'utf8');
  fs.unlinkSync(role);
  const source = f.put('library/agents/fixture.toml', original + 'sandbox_mode = "read-only"\n');
  f.device.roots.subagents = path.dirname(source);
  f.saveDevice();
  const inspect = (...selection) => ok(f.invoke('preview', '--json', '--engine', 'codex', ...selection));
  const start = (...selection) => ok(f.invoke(...selection, '--', 'codex', 'Probe'));
  const ref = 'agents.fixture_agent.config_file=' + JSON.stringify(source);
  for (const mode of ['read-only', 'workspace-write']) {
    const reviewed = original + 'sandbox_mode = ' + JSON.stringify(mode) + '\n';
    fs.writeFileSync(source, reviewed);
    assert.equal(inspect('--env', 'sample').native.selection.subagents[0].status, 'session-agent-configured');
    assert.ok(start('--env', 'sample').argv.includes(ref));
    assert.ok(!start().argv.includes(ref));
    assert.equal(fs.readFileSync(source, 'utf8'), reviewed);
    assert.equal(fs.existsSync(role), false);
  }
  fs.writeFileSync(source, original + 'sandbox_mode = "danger-full-access"\n');
  const unverified = inspect('--env', 'sample');
  assert.equal(unverified.native.selection.subagents[0].status, 'skipped');
  assert.match(unverified.issues.join(' '), /未验证的运行或权限覆盖/);
  assert.ok(!start('--env', 'sample').argv.includes(ref));
});

test('role discovery stops at the project boundary for both Codex account homes', { skip: process.platform !== 'linux' }, t => {
  const f = fixture(t);
  const name = 'fixture.toml';
  const project = f.abs('home/workspace');
  const nested = f.abs('home/workspace/nested');
  const notebook = f.abs('home/.codex-profiles/notebook');
  const primary = f.abs('home/.codex');
  const definition = { name: 'fixture_agent', description: 'Fixture role.', developer_instructions: 'Fixture.',
    sandbox_mode: 'read-only' };
  const shared = f.put('library/agents/' + name, encodeToml(definition));
  f.device.roots.subagents = path.dirname(shared);
  f.saveDevice();

  for (const root of [primary, notebook]) {
    fs.mkdirSync(path.join(root, 'agents'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(root, 'config.toml'), '', { mode: 0o600 });
    fs.symlinkSync(shared, path.join(root, 'agents', name));
  }
  f.put('home/workspace/.git/HEAD', 'ref: refs/heads/main\n');
  fs.mkdirSync(nested);

  function preview(root, cwd) {
    const result = ok(spawnSync(process.execPath, [cli, 'preview', '--json', '--engine', 'codex', '--env', 'sample'],
      { env: { ...f.env, CODEX_HOME: root }, cwd, encoding: 'utf8', timeout: 8000 }));
    assert.equal(result.native.root, root);
    return result;
  }
  const roleStatus = view => view.native.selection.subagents[0].status;
  const projectRole = f.put('home/workspace/.codex/agents/project-file.toml', encodeToml(definition));
  for (const root of [primary, notebook]) {
    assert.equal(roleStatus(preview(root, f.work)), 'native-definition-matched');
    assert.equal(roleStatus(preview(root, nested)), 'native-project-role-preserved');
    for (const changed of [{ developer_instructions: 'Other project role.' }, { sandbox_mode: 'workspace-write' }]) {
      fs.writeFileSync(projectRole, encodeToml({ ...definition, ...changed }));
      const conflict = preview(root, nested);
      assert.equal(roleStatus(conflict), 'skipped');
      assert.match(conflict.issues.join(' '), /Codex 项目原生角色同名/);
    }
    fs.writeFileSync(projectRole, encodeToml(definition));
  }

  fs.unlinkSync(projectRole);
  for (const root of [primary, notebook]) {
    assert.equal(roleStatus(preview(root, nested)), 'native-definition-matched');
  }
  // A non-project cwd ignores parent sources. A user marker explicitly selects that parent.
  const fragment = f.abs('home/fragment/nested');
  fs.mkdirSync(fragment, { recursive: true });
  f.put('home/fragment/.codex/agents/custom.toml', encodeToml(definition));
  f.put('home/fragment/.custom-root', '');
  for (const root of [primary, notebook]) {
    assert.equal(roleStatus(preview(root, fragment)), 'native-definition-matched');
    fs.writeFileSync(path.join(root, 'config.toml'), 'project_root_markers = [".custom-root"]\n');
    assert.equal(roleStatus(preview(root, fragment)), 'native-project-role-preserved');
  }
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
  const args = ['doctor', '--json', '--engine', 'codex', '--env', 'sample'];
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
  const args = ['--env', 'sample', '--', 'codex'];
  assert.ok(!ok(f.invoke(...args)).argv.some(arg => arg.startsWith('skills.config=')));
  f.native.skills = { config: [{ path: f.abs('home/.agents/skills/beta/SKILL.md'), enabled: false }] };
  f.saveNative();
  assert.ok(!ok(f.invoke(...args)).argv.some(arg => arg.startsWith('skills.config=')));
  assert.equal(ok(f.invoke('--', 'codex')).cwd, f.work);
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
  assert.equal(ok(f.invoke('--', 'codex')).cwd, f.work);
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
