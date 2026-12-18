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

// Real Codex catalog + a disposable stdio server that validates fixture data
// and refuses writes. No real tool, credentials, model, network or login state.
assert.ok(!fs.existsSync('/etc/codex'), 'No machine config overlay permitted in fixture');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-codex-mcp-'));
try {
  const home = path.join(tmp, 'home'), cwd = path.join(tmp, 'workspace'), native = path.join(home, '.codex');
  const assets = path.join(home, '.agents/skills/md-fixture');
  for (const dir of [assets, native, cwd]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(native, 'AGENTS.md'), 'Synthetic local guidance only.\n');
  fs.writeFileSync(path.join(assets, 'SKILL.md'), '---\nname: md-fixture\ndescription: Discovery footprint only.\n---\n');
  const server = path.join(tmp, 'fixture-server.mjs');
  const tool = { name: 'catalog_marker', description: 'Read a fixed synthetic marker.', inputSchema: { type: 'object',
    properties: { key: { type: 'string', enum: ['fixture'] } }, required: ['key'], additionalProperties: false } };
  const writeTool = { ...tool, name: 'write_marker', description: 'Always refused by the fixture service.' };
  const audit = path.join(tmp, 'tool-audit.jsonl');
  fs.writeFileSync(server, `import { createInterface } from 'node:readline';
    import { appendFileSync } from 'node:fs';
    for await (const line of createInterface({input:process.stdin})) {
      const msg = JSON.parse(line);
      if (!Object.hasOwn(msg, 'id')) continue;
      const result = msg.method === 'initialize' ? { protocolVersion:msg.params.protocolVersion, capabilities:{tools:{}}, serverInfo:{name:'synthetic-catalog',version:'1.0.0'} }
        : msg.method === 'tools/list' ? {tools:${JSON.stringify([tool, writeTool])}} : {};
      if (msg.method === 'tools/call') {
        const { name, arguments: args } = msg.params;
        const verdict = name !== 'catalog_marker' ? 'fixture-permission-denied' :
          args && Object.keys(args).length === 1 && args.key === 'fixture' ? 'fixture-read' : 'fixture-schema-denied';
        appendFileSync(${JSON.stringify(audit)}, verdict+'\\n');
        result.isError = verdict !== 'fixture-read';
        result.content = [{type:'text',text:verdict}];
      }
      console.log(JSON.stringify({jsonrpc:'2.0',id:msg.id,result}));
    }`);
  const config = path.join(native, 'config.toml');
  const configured = `[mcp_servers.fixture]\ncommand=${JSON.stringify(process.execPath)}\nargs=[${JSON.stringify(server)}]\nenabled_tools=["catalog_marker"]\n`;
  fs.writeFileSync(config, configured, { mode: 0o600 });
  const ambient = { HOME: home, PATH: process.env.PATH, TMPDIR: tmp, DISABLE_TELEMETRY: '1' };
  const device = { version: 1, platform: 'linux', roots: { fixture: path.dirname(assets) }, workspaces: { demo: [cwd] } };
  const policy = { version: 1, registry: {}, projects: { demo: {} }, engines: ['codex'], codexContracts: { lab: {
    projects: ['demo'], sourceRoot: 'fixture', selected: ['md-fixture'], visible: ['md-fixture'], explicit: [], disabled: [], nativeHooks: [], mcp: ['fixture'],
  } } };
  const ctx = { project: 'demo', engine: 'codex', workspace: cwd };
  const spec = probeVersion(device, 'codex', { ambient, temp: tmp });
  assert.ok(spec.compatible);
  const plan = prepare(policy, device, ctx, { ambient });
  assert.equal(plan.view.native.contract.skillsStatus, 'matched-static');
  assert.equal(plan.view.native.contract.mcp[0].status, 'configured-not-connected');
  assert.throws(() => new SessionStore(tmp).apply(plan), { code: 'PLAN_BLOCKED' });
  const inventory = (args, withFixture, exercise = false) => new Promise((resolve, reject) => {
    const calls = 'connect,sendto,sendmsg,sendmmsg,io_uring_setup';
    const child = spawn('/usr/bin/strace', ['-qq', '-f', '-o', '/dev/null', '-e', `inject=${calls}:error=EPERM`,
      spec.file, ...spec.prefix, ...args, 'app-server'], { cwd, env: ambient, detached: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* exited */ } }, 12000);
    const request = [{ id: 1, method: 'initialize', params: { clientInfo: { name: 'acm-mcp-lab', version: '1' }, capabilities: { experimentalApi: true } } }, { method: 'initialized' },
      { id: 2, method: 'mcpServerStatus/list', params: withFixture ? { serverName: 'fixture' } : {} }];
    let answer;
    const responses = [];
    const send = row => child.stdin.write(JSON.stringify(row) + '\n');
    const cases = [ ['catalog_marker', { key: 'fixture' }], ['catalog_marker', { key: 42 }], ['write_marker', { key: 'fixture' }] ];
    let thread;
    const call = i => send({ id: 4 + i, method: 'mcpServer/tool/call', params: { threadId: thread, server: 'fixture',
      tool: cases[i][0], arguments: cases[i][1] } });
    createInterface({ input: child.stdout }).on('line', (line) => {
      let row;
      try { row = JSON.parse(line); } catch { return; }
      if (row.id === 2) {
        answer = row.result?.data;
        if (!exercise) child.stdin.end();
        else send({ id: 3, method: 'thread/start', params: { cwd, ephemeral: true, approvalPolicy: 'never', sandbox: 'read-only' } });
      } else if (row.id === 3) {
        thread = row.result?.thread?.id;
        if (thread) call(0);
        else child.stdin.end();
      } else if (row.id >= 4 && row.id <= 6 && !row.method) {
        responses.push(row);
        if (row.id === 6) child.stdin.end();
        else call(row.id - 3);
      }
    });
    child.stdin.on('error', () => {});
    child.on('error', reject);
    child.on('close', () => { clearTimeout(timer); if (answer && (!exercise || responses.length === 3)) resolve(exercise ? { answer, responses } : answer); else reject(new Error('Synthetic MCP status unavailable')); });
    child.stdin.write(request.map(value => JSON.stringify(value)).join('\n') + '\n');
  });
  const inherited = nativeLaunchArgs(tmp, plan);
  assert.deepEqual(inherited, []);
  const read = async args => {
    const server = (await inventory(args, true)).find(x => x.name === 'fixture');
    assert.ok(server && !server.toolsError);
    assert.deepEqual(Object.keys(server.tools), ['catalog_marker']);
    const observed = server.tools.catalog_marker;
    assert.equal(observed.name, tool.name);
    assert.deepEqual(observed.inputSchema, tool.inputSchema);
    return observed;
  };
  const one = await read([]), two = await read(inherited);
  assert.deepEqual(two, one);
  assert.equal(fs.readFileSync(config, 'utf8'), configured);
  const { responses } = await inventory(inherited, true, true);
  assert.deepEqual(responses[0].result, { content: [{ type: 'text', text: 'fixture-read' }], isError: false });
  assert.deepEqual(responses[1].result, { content: [{ type: 'text', text: 'fixture-schema-denied' }], isError: true });
  assert.match(responses[2].error?.message ?? '', /write_marker.*disabled/);
  assert.deepEqual(fs.readFileSync(audit, 'utf8').trim().split('\n'), ['fixture-read', 'fixture-schema-denied']);
  // The engine sees no fixture when its test registration is removed; the preflight refuses it.
  fs.writeFileSync(config, '');
  assert.equal(prepare(policy, device, ctx, { ambient }).view.native.contract.mcp[0].status, 'not-configured');
  assert.ok(!(await inventory([], false)).some(x => x.name === 'fixture'));
  console.log(JSON.stringify({ engine: spec.version, tool: tool.name, schemaSha256: hash(JSON.stringify(two.inputSchema)),
    missingRegistrationDetected: true, runtimeFixtureOnly: true, readPassed: true, invalidSchemaRejectedAtFixture: true,
    writeHiddenAndRejectedByCodexBeforeService: true, fixtureCalls: 2, modelCalls: 0 }));
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
