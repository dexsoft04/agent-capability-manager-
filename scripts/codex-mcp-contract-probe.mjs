import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { probeVersion } from '../core/adapters.mjs';
import { hash, prepare } from '../core/plan.mjs';
import { nativeLaunchArgs } from '../core/native.mjs';
import { SessionStore } from '../core/store.mjs';

// Real Codex catalog + a disposable synthetic stdio server. No tools/call, no real
// scripts, no leases, no authentication, no prompt, no remote or login state.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-codex-mcp-'));
try {
  const home = path.join(tmp, 'home'), cwd = path.join(tmp, 'workspace'), native = path.join(home, '.codex');
  const assets = path.join(home, '.agents/skills/md-fixture');
  for (const dir of [assets, native, cwd]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(native, 'AGENTS.md'), 'Synthetic local guidance only.\n');
  fs.writeFileSync(path.join(assets, 'SKILL.md'), '---\nname: md-fixture\ndescription: Discovery footprint only.\n---\n');
  const server = path.join(tmp, 'fixture-server.mjs');
  const tool = { name: 'catalog_marker', description: 'A synthetic schema; never call.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } };
  fs.writeFileSync(server, `import { createInterface } from 'node:readline';
    for await (const line of createInterface({input:process.stdin})) {
      const msg = JSON.parse(line);
      if (!Object.hasOwn(msg, 'id')) continue;
      if (msg.method === 'tools/call') throw new Error('Unexpected tool execution');
      const result = msg.method === 'initialize' ? { protocolVersion:msg.params.protocolVersion, capabilities:{tools:{}}, serverInfo:{name:'synthetic-catalog',version:'1.0.0'} }
        : msg.method === 'tools/list' ? {tools:[${JSON.stringify(tool)}]} : {};
      console.log(JSON.stringify({jsonrpc:'2.0',id:msg.id,result}));
    }`);
  const config = path.join(native, 'config.toml');
  const configured = `[mcp_servers.fixture]\ncommand=${JSON.stringify(process.execPath)}\nargs=[${JSON.stringify(server)}]\n`;
  fs.writeFileSync(config, configured, { mode: 0o600 });
  const ambient = { HOME: home, PATH: process.env.PATH, TMPDIR: tmp, DISABLE_TELEMETRY: '1' };
  const device = { version: 1, platform: 'linux', roots: { fixture: path.dirname(assets) }, workspaces: { demo: [cwd] } };
  const policy = { version: 1, registry: {}, projects: { demo: {} }, bots: { terminal: {} }, engines: ['codex'], codexContracts: { lab: {
    projects: ['demo'], sourceRoot: 'fixture', selected: ['md-fixture'], visible: ['md-fixture'], explicit: [], disabled: [], nativeHooks: [], mcp: ['fixture'],
  } } };
  const ctx = { project: 'demo', bot: 'terminal', engine: 'codex', workspace: cwd };
  const spec = probeVersion(device, 'codex', { ambient, temp: tmp });
  assert.ok(spec.compatible);
  const plan = prepare(policy, device, ctx, { ambient });
  assert.equal(plan.view.native.contract.skillsStatus, 'matched-static');
  assert.equal(plan.view.native.contract.mcp[0].status, 'configured-not-connected');
  assert.throws(() => new SessionStore(tmp).apply(plan), { code: 'PLAN_BLOCKED' });
  const inventory = (args, withFixture) => new Promise((resolve, reject) => {
    const calls = 'connect,sendto,sendmsg,sendmmsg,io_uring_setup';
    const child = spawn('/usr/bin/strace', ['-qq', '-f', '-o', '/dev/null', '-e', `inject=${calls}:error=EPERM`,
      spec.file, ...spec.prefix, ...args, 'app-server'], { cwd, env: ambient, detached: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* exited */ } }, 12000);
    const request = [{ id: 1, method: 'initialize', params: { clientInfo: { name: 'acm-mcp-lab', version: '1' } } }, { method: 'initialized' },
      { id: 2, method: 'mcpServerStatus/list', params: withFixture ? { serverName: 'fixture' } : {} }];
    let answer;
    createInterface({ input: child.stdout }).on('line', (line) => {
      try { const row = JSON.parse(line); if (row.id === 2) { answer = row.result?.data; child.stdin.end(); } } catch { /* protocol only */ }
    });
    child.stdin.on('error', () => {});
    child.on('error', reject);
    child.on('close', () => { clearTimeout(timer); if (answer) resolve(answer); else reject(new Error('Synthetic MCP status unavailable')); });
    child.stdin.write(request.map(value => JSON.stringify(value)).join('\n') + '\n');
  });
  const inherited = nativeLaunchArgs(tmp, plan);
  assert.deepEqual(inherited, []);
  const read = async args => {
    const server = (await inventory(args, true)).find(x => x.name === 'fixture');
    assert.ok(server && !server.toolsError);
    const observed = server.tools.catalog_marker;
    assert.equal(observed.name, tool.name);
    assert.deepEqual(observed.inputSchema, tool.inputSchema);
    return observed;
  };
  const one = await read([]), two = await read(inherited);
  assert.deepEqual(two, one);
  assert.equal(fs.readFileSync(config, 'utf8'), configured);
  // The engine sees no fixture when its test registration is removed; the preflight refuses it.
  fs.writeFileSync(config, '');
  assert.equal(prepare(policy, device, ctx, { ambient }).view.native.contract.mcp[0].status, 'not-configured');
  assert.ok(!(await inventory([], false)).some(x => x.name === 'fixture'));
  console.log(JSON.stringify({ engine: spec.version, tool: tool.name, schemaSha256: hash(JSON.stringify(two.inputSchema)),
    missingRegistrationDetected: true, runtimeFixtureOnly: true, serviceCalls: 0, modelCalls: 0 }));
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
