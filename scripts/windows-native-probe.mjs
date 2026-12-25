// Run on a Windows host with Codex installed. Writes only to temporary paths. Account skills can still be discovered.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { executable, probeVersion } from '../core/adapters.mjs';
import { encodeToml, loadPolicy, tomlLiteral } from '../core/config.mjs';
import { linkSkill, prepare } from '../core/plan.mjs';
import { nativeLaunchArgs } from '../core/native-launch.mjs';

assert.equal(process.platform, 'win32');
const cli = fileURLToPath(new URL('../bin/acm.mjs', import.meta.url));
const tmp = fs.mkdtempSync(path.join(process.argv[2] ?? os.tmpdir(), 'acm native-'));
const join = name => path.join(tmp, name);
const cwd = join('work space'), home = join('home'), root = join('home/.codex');
const put = (name, value) => {
  const file = join(name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value);
  return file;
};
const exe = executable({}, 'codex').file;
const env = { USERPROFILE: home, CODEX_HOME: root, APPDATA: join('home/AppData/Roaming'),
  LOCALAPPDATA: join('home/AppData/Local'), TEMP: join('home/AppData/Local/Temp'), TMP: join('home/AppData/Local/Temp'),
  SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATH: process.env.PATH,
  OPENAI_BASE_URL: 'http://127.0.0.1:1/v1', HTTPS_PROXY: 'http://127.0.0.1:1', HTTP_PROXY: 'http://127.0.0.1:1',
  DISABLE_TELEMETRY: '1' };
const call = (bin, args) => spawnSync(bin, args, { env, cwd, encoding: 'utf8', timeout: 20000, maxBuffer: 4194304 });
const ok = result => {
  assert.equal(result.status, 0, result.stderr?.slice(-800) || result.error?.message);
  return result.stdout;
};

// Diagnostic interface only. The ACM launcher itself always invokes the native CLI.
async function rpc(args, inspect) {
  const child = spawn(exe, [...args, 'app-server'], { env, cwd, stdio: ['pipe', 'pipe', 'ignore'] });
  const pending = new Map();
  let id = 0;
  const send = row => child.stdin.write(JSON.stringify(row) + '\n');
  const request = (method, params) => new Promise((resolve, reject) => {
    pending.set(++id, { resolve, reject });
    send({ id, method, params });
  });
  const timer = setTimeout(() => child.kill(), 20000);
  const closed = new Promise(resolve => child.once('close', () => {
    clearTimeout(timer);
    for (const row of pending.values()) row.reject(new Error('Diagnostic process exited'));
    resolve();
  }));
  createInterface({ input: child.stdout }).on('line', line => {
    const row = JSON.parse(line), waiter = pending.get(row.id);
    if (!waiter || row.method) return;
    pending.delete(row.id);
    if (row.error) waiter.reject(new Error(row.error.message));
    else waiter.resolve(row.result);
  });
  try {
    await request('initialize', { clientInfo: { name: 'acm-check', version: '1' }, capabilities: { experimentalApi: true } });
    send({ method: 'initialized' });
    return await inspect(request);
  } finally { child.stdin.end(); await closed; }
}

try {
  for (const dir of [env.TEMP, env.APPDATA, root, path.join(cwd, '.git')]) fs.mkdirSync(dir, { recursive: true });
  const instruction = 'Independent ACM marker 中文\r\n';
  const device = { version: 1, platform: 'win32', allowedWorkspaces: [cwd], acmProfiles: { sample: [cwd] },
    engines: { codex: { executable: exe } }, roots: { rules: root, instructions: join('notes'),
      'skills-third-party': join('library'), mcp: join('servers'), hooks: join('audit'), subagents: join('roles') },
    instructionApprovals: { 'sample.md': createHash('sha256').update(instruction).digest('hex') } };
  const policyPath = put('home/.agents/acm/config.toml', encodeToml({ version: 2, rules: { file: 'AGENTS.md' },
    skills: { visible: ['alpha', 'beta'] } }));
  put('home/.agents/acm/profiles/sample.toml', encodeToml({ instructions: { file: 'sample.md' },
    skills: { disabled: ['beta'] }, workflows: { explicit: ['demo-flow'] }, subagents: { enabled: ['fixture_agent'] },
    mcp: { enabled: ['fixture'] }, hooks: { enabled: ['audit_check'] } }));
  put('home/.config/acm/device.toml', encodeToml(device));
  put('notes/sample.md', instruction);
  put('home/.codex/AGENTS.md', 'User marker');
  put('work space/AGENTS.override.md', 'Workspace marker');
  put('home/.codex/local.config.toml', encodeToml({ skills: { config: [{
    path: join('home/.codex/skills/gamma/SKILL.md'), enabled: false }] } }));
  put('roles/agent.toml', encodeToml({ name: 'fixture_agent', description: 'Synthetic role', developer_instructions: 'Synthetic instructions' }));
  const script = put('audit/audit_check.py', 'import pathlib\npathlib.Path(__file__).with_suffix(".ok").write_text("ok")\n');
  const python = ok(call('python.exe', ['-IBS', '-c', 'import sys;print(sys.executable)'])).trim().replaceAll('\\', '/');
  assert.match(python, /^[a-z]:[A-Za-z0-9_./-]+$/i);
  const command = python + ' "' + script.replaceAll('\\', '/') + '"';
  const handlers = [{ hooks: [{ type: 'command', command: 'false', command_windows: command, timeout: 5 }] }];
  put('audit/config.toml', encodeToml({ hooks: { SessionStart: handlers } }));
  const server = put('servers/fixture.mjs', `import {createInterface} from 'node:readline';
for await (const line of createInterface({input:process.stdin})) {
  const {id,method,params}=JSON.parse(line);
  if (id == null) continue;
  const result=method==='initialize'?{protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}:
    method==='tools/list'?{tools:[{name:'read_marker',description:'Test',inputSchema:{type:'object',properties:{}}}]}:
    method==='tools/call'?{content:[{type:'text',text:'fixture-read'}]}:{};
  console.log(JSON.stringify({id,jsonrpc:'2.0',result}));
}`);
  put('servers/config.toml', encodeToml({ mcp_servers: { fixture: { command: process.execPath, args: [server] } } }));
  const plan = (acmProfile, codexProfile) => {
    const { policy } = loadPolicy(policyPath, { profile: acmProfile });
    return prepare(policy, device, { workspace: cwd, engine: 'codex', acmProfile, codexProfile },
      { ambient: env, configRoot: path.dirname(policyPath) });
  };
  for (const id of ['alpha', 'beta', 'demo-flow', 'gamma']) {
    put('library/' + id + '/SKILL.md', '---\nname: ' + id + '\ndescription: Test ' + id + '.\n---\n');
    if (id === 'demo-flow') put('library/demo-flow/agents/openai.yaml', 'policy:\n  allow_implicit_invocation: false\n');
    linkSkill(device, 'third-party', id, env);
  }
  // Windows resolves the user skill directory via the OS account. Test only inside
  // the synthetic CODEX_HOME, with the same installed junctions and no account writes.
  fs.renameSync(join('home/.agents/skills'), join('home/.codex/skills'));
  const version = probeVersion(device, 'codex', { ambient: env });
  assert.ok(version.compatible);
  const plain = plan();
  assert.equal(plan(undefined, 'missing').view.native.status, 'blocked');
  assert.deepEqual(plain.view.issues, []);
  const pending = plan('sample');
  assert.ok(pending.view.native.selection?.hooks?.nativeReview?.length, JSON.stringify(pending.view.issues));
  const hook = await rpc(['-c', 'hooks.SessionStart=' + tomlLiteral(handlers)],
    async request => (await request('hooks/list', { cwds: [cwd] })).data[0].hooks[0]);
  assert.equal(hook.command, command);
  assert.equal(hook.trustStatus, 'untrusted');
  // Simulate an existing native decision for this one synthetic handler, never the operator's state.
  const config = put('home/.codex/config.toml', encodeToml({ features: { hooks: true, multi_agent: true }, projects: { [cwd]: { trust_level: 'trusted' } },
    model_provider: 'offline', model_providers: { offline: { name: 'Local only', wire_api: 'responses',
      base_url: 'http://127.0.0.1:1/v1', env_key: 'ACM_TEST_MISSING_KEY' } },
    hooks: { state: { [hook.key]: { trusted_hash: hook.currentHash } } } }));
  const original = fs.readFileSync(config);
  const selected = plan('sample'), named = plan('sample', 'local');
  for (const p of [selected, named]) assert.deepEqual(p.view.issues, []);
  const entry = (...args) => call(process.execPath, [cli, ...args]);
  assert.match(ok(entry('--', 'codex', '--version')), /codex-cli/);
  assert.match(ok(entry('--env', 'sample', '--', 'codex', '-p', 'local', '--version')), /codex-cli/);
  const args = p => nativeLaunchArgs('', p);
  const render = p => JSON.parse(ok(call(exe, [...args(p), 'debug', 'prompt-input', 'check'])))
    .flatMap(row => row.content ?? []).map(item => item.text).join('\n');
  const before = render(plain);
  assert.ok(before.includes('- beta:'));
  for (const p of [selected, named]) {
    const text = render(p);
    for (const token of ['User marker', 'Workspace marker', 'Independent ACM marker 中文', '- alpha:'])
      assert.equal(text.split(token).length, 2, token);
    assert.ok(!/^- (beta|demo-flow):/m.test(text));
    assert.equal(text.includes('- gamma:'), p !== named);
  }
  await rpc(args(selected).filter(a => a !== '--no-daemon'), async request => {
    const { config: loaded } = await request('config/read', { cwd });
    assert.equal(loaded.agents.fixture_agent.config_file, join('roles/agent.toml'));
    assert.equal(loaded.agents.fixture_agent.description, 'Synthetic role');
    const rows = (await request('hooks/list', { cwds: [cwd] })).data[0].hooks;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].currentHash, hook.currentHash);
    assert.equal(rows[0].trustStatus, 'trusted');
    const skills = (await request('skills/list', { cwds: [cwd] })).data[0].skills;
    assert.equal(skills.find(row => row.name === 'demo-flow')?.enabled, true);
    assert.equal(skills.find(row => row.name === 'beta')?.enabled, false);
    const catalog = await request('mcpServerStatus/list', { serverName: 'fixture' });
    assert.ok(JSON.stringify(catalog).includes('read_marker'));
    const { thread } = await request('thread/start', { cwd, ephemeral: true, sandbox: 'read-only' });
    const response = await request('mcpServer/tool/call', { threadId: thread.id, server: 'fixture', tool: 'read_marker', arguments: {} });
    assert.ok(JSON.stringify(response).includes('fixture-read'));
    await request('turn/start', { threadId: thread.id, input: [{ type: 'text', text: 'offline fixture' }] });
    for (let i = 0; i < 50 && !fs.existsSync(join('audit/audit_check.ok')); i++) await delay(100);
  });
  assert.ok(fs.existsSync(join('audit/audit_check.ok')), 'Missing native hook execution');
  assert.deepEqual(fs.readFileSync(config), original);
  assert.equal(fs.readdirSync(env.TEMP).filter(name => name.startsWith('acm-sessions-')).flatMap(name => fs.readdirSync(path.join(env.TEMP, name))).length, 0);
  put('audit/config.toml', encodeToml({ hooks: { SessionStart: [{ hooks: [{ ...handlers[0].hooks[0], timeout: 4 }] }] } }));
  assert.ok(plan('sample').view.native.selection.hooks.nativeReview.length);
  console.log(JSON.stringify({ version: version.version, profiles: ['default', 'sample', 'sample + -p local'],
    skills: true, subagent: 'config-read', workflow: 'explicit', hook: 'executed', mcp: 'fixture-read', modelCalls: 0 }));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
