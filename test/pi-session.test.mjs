import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/acm.mjs', import.meta.url));
const pi = process.env.ACM_TEST_PI;
const platform = process.platform;
const supported = platform === 'linux';
const quote = JSON.stringify;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-pi-session-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, 'workspace');
  const home = path.join(root, 'home');
  const config = path.join(root, 'acm');
  fs.mkdirSync(cwd);
  fs.mkdirSync(home);
  const put = (rel, body) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, body, { mode: 0o600 });
    return file;
  };
  put('acm/config.toml', 'version=2\n');
  const env = { HOME: home, PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, TMPDIR: root, PI_OFFLINE: '1',
    ACM_CONFIG_DIR: config, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const profile = (name, body) => put(`acm/profiles/${name}.toml`, body);
  const device = (roots, engine) => put('acm/device.toml', `version=1\nplatform=${quote(platform)}\n[roots]\n` +
    Object.entries(roots).map(([name, dir]) => `${name}=${quote(path.join(root, dir))}\n`).join('') + `\n[engines.pi]\n${engine}\n`);
  const invoke = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: 'utf8', timeout: 20000 });
  return { root, cwd, env, put, profile, device, invoke };
}

test('Pi doctor distinguishes the compatible series from versions actually tested', { skip: !supported }, t => {
  const { put, device, invoke } = fixture(t);
  const stub = put('version-probe.mjs', 'console.log("1.13.0");');
  device({}, `executable=${quote(process.execPath)}\nnodeEntry=${quote(stub)}`);
  const doctor = invoke('doctor', '--engine', 'pi', '--json');
  assert.equal(doctor.status, 0, doctor.stdout + doctor.stderr);
  const view = JSON.parse(doctor.stdout);
  assert.deepEqual(view.installed, { version: '1.13.0', compatible: true });
  assert.equal(view.compatibleVersionRange, '>=1.11.0 <2.0.0');
  assert.deepEqual(view.verifiedVersions, ['1.11.0', '1.12.0']);
  fs.writeFileSync(stub, 'console.log("2.0.0");');
  const unsupported = invoke('doctor', '--engine', 'pi', '--json');
  assert.equal(unsupported.status, 2);
  assert.match(unsupported.stdout, /outside the stable compatible range/);
});

test('Pi stages read-only roles and reports the unsupported writer contract', { skip: !supported }, t => {
  const { cwd, put, profile, device, invoke } = fixture(t);
  const stub = put('fixture-pi.mjs', 'console.log(JSON.stringify(process.argv.slice(2)));');
  const source = put('library/custom-review.toml', 'name="custom_review"\ndescription="Specimen"\n' +
    'developer_instructions="PRIVATE_FIXTURE_INSTRUCTIONS"\nsandbox_mode="read-only"\n');
  put('library/custom-writer.toml', 'name="custom_writer"\ndescription="Specimen"\n' +
    'developer_instructions="Fixture work instructions."\nsandbox_mode="workspace-write"\n');
  const project = put('workspace/.pi/agents/custom-review.md', '---\nname: custom_review\ndescription: Project owner\n---\nProject instructions.\n');
  profile('review', '[subagents]\nenabled=["custom_review","custom_writer","missing"]\n');
  profile('off', '[subagents]\ndisabled=["custom_review"]\n');
  device({ subagents: 'library' }, `executable=${quote(process.execPath)}\nnodeEntry=${quote(stub)}`);

  const selected = invoke('preview', '--engine', 'pi', '--env', 'review', '--json');
  assert.equal(selected.status, 0, selected.stderr);
  assert.ok(!selected.stdout.includes('PRIVATE_FIXTURE_INSTRUCTIONS'));
  const view = JSON.parse(selected.stdout);
  assert.deepEqual(view.subagents.map(({ id, status, nativeDiscovery }) => [id, status, nativeDiscovery]), [
    ['custom_review', 'session-role-read-only', 'preserved'], ['custom_writer', 'projection-unavailable', 'preserved'],
    ['missing', 'unverified', 'preserved'],
  ]);
  assert.equal(view.subagents[0].requestedSandbox, 'read-only');
  assert.deepEqual(view.subagents[0].invocation, { tool: 'acm_review', role: 'custom_review' });
  assert.equal(view.subagents[0].enforcement, 'native-tool-allowlist');
  assert.match(view.subagents[1].reason, /no workspace-write sandbox/);
  assert.match(view.subagents[2].reason, /role file is missing/);

  const withoutRole = JSON.parse(invoke('preview', '--engine', 'pi', '--env', 'review,off', '--json').stdout);
  assert.equal(withoutRole.subagents[0].status, 'session-omitted');
  assert.deepEqual(withoutRole.unsupported.subagents.map(({ id }) => id), ['custom_writer', 'missing']);
  assert.equal(JSON.parse(invoke('preview', '--engine', 'pi', '--json').stdout).subagents, undefined);
  const unintercepted = invoke('--env', 'review', '--', 'pi', '--mode', 'rpc');
  assert.equal(unintercepted.status, 0, unintercepted.stderr);
  const injected = JSON.parse(unintercepted.stdout);
  assert.equal(injected[0], '--extension');
  assert.equal(path.basename(injected[1]), 'pi-session-roles.mjs');
  assert.deepEqual(injected.slice(2), ['--mode', 'rpc']);
  assert.equal(fs.existsSync(injected[1]), false);
  const optOut = invoke('--env', 'review', '--', 'pi', '--no-extensions', '--mode', 'rpc');
  assert.deepEqual(JSON.parse(optOut.stdout), ['--no-extensions', '--mode', 'rpc']);
  const optOutPreview = invoke('preview', '--engine', 'pi', '--env', 'review', '--json', '--', '--no-extensions');
  assert.equal(optOutPreview.status, 0, optOutPreview.stderr);
  assert.equal(JSON.parse(optOutPreview.stdout).subagents[0].status, 'native-option-preserved');
  assert.match(fs.readFileSync(project, 'utf8'), /Project instructions/);
  assert.match(fs.readFileSync(source, 'utf8'), /PRIVATE_FIXTURE_INSTRUCTIONS/);
  assert.equal(fs.existsSync(path.join(cwd, '.pi', 'agents', 'missing.md')), false);
});

test('Pi no-MCP option suppresses ACM registration without claiming a literal native prompt', { skip: !supported }, t => {
  const { put, profile, device, invoke } = fixture(t);
  const stub = put('fixture-pi.mjs', `
    import fs from 'node:fs';
    const args = process.argv.slice(2);
    const extension = args.indexOf('--extension');
    console.log(JSON.stringify({ args, staged: extension >= 0 && fs.readFileSync(args[extension + 1], 'utf8') }));
  `);
  const command = put('mcp/fixture-mcp', '#!/bin/sh\nexit 1\n');
  fs.chmodSync(command, 0o700);
  const digest = createHash('sha256').update(fs.readFileSync(command)).digest('hex');
  put('mcp/config.toml', `[mcp_servers.fixture-mcp]\ncommand=${quote(command)}\n`);
  put('bindings/linux-pi.toml', `version=1\n[mcp.fixture-mcp]\ncommand_sha256=${quote(digest)}\n`);
  profile('mcp', '[mcp]\nenabled=["fixture-mcp"]\n');
  device({ mcp: 'mcp', 'session-bindings': 'bindings' }, `executable=${quote(process.execPath)}\nnodeEntry=${quote(stub)}`);
  const disabled = invoke('--env', 'mcp', '--', 'pi', '--no-mcp', '--', 'hello');
  assert.equal(disabled.status, 0, disabled.stderr);
  assert.deepEqual(JSON.parse(disabled.stdout), { args: ['--no-mcp', '--', 'hello'], staged: false });
  const literal = invoke('--env', 'mcp', '--', 'pi', '--', '--no-mcp');
  assert.equal(literal.status, 0, literal.stderr);
  assert.match(JSON.parse(literal.stdout).staged, /fixture-mcp/);
});

test('installed Pi routes the same ACM Skill by Auto, Manual and Disabled mode',
  { skip: !supported || !pi, timeout: 45000 }, async t => {
    const { cwd, env, put, profile, device } = fixture(t);
    const id = 'acm-pi-native-fixture';
    const description = 'ACM_PI_NATIVE_DESCRIPTION_6702';
    const body = 'ACM_PI_NATIVE_BODY_6702';
    const content = `---\nname: ${id}\ndescription: ${description}\nlicense: MIT\nmetadata:\n  owner: fixture\n---\n${body}\n`;
    const skill = put(`library/${id}/SKILL.md`, content);
    device({ 'skills-personal': 'library' }, `executable=${quote(pi)}`);
    profile('auto', `[skills]\nvisible=[${quote(id)}]\n`);
    profile('manual', `[skills]\nexplicit=[${quote(id)}]\n`);
    profile('off', `[skills]\ndisabled=[${quote(id)}]\n`);

    const requests = new Map();
    const server = createServer(async (req, res) => {
      let bytes = '';
      for await (const chunk of req) bytes += chunk;
      const payload = JSON.parse(bytes);
      const system = JSON.stringify(payload.messages.filter(({ role }) => role === 'system' || role === 'developer'));
      const user = JSON.stringify(payload.messages.filter(({ role }) => role === 'user'));
      const tag = /probe-([a-z]+)/.exec(user)?.[1];
      requests.set(tag, { name: system.includes(id), description: system.includes(description), body: user.includes(body) });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const [delta, reason] of [[{ role: 'assistant' }, null], [{ content: 'Fixture complete' }, 'stop']]) {
        const data = { id: 'acm-pi-fixture', object: 'chat.completion.chunk', model: 'acm-fixture',
          choices: [{ index: 0, delta, finish_reason: reason }] };
        res.write(`data: ${JSON.stringify(data)}\n\n`);
      }
      res.end('data: [DONE]\n\n');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.close(); server.closeAllConnections(); });
    put('home/.pi/agent/models.json', JSON.stringify({ providers: { fixture: {
      baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions', apiKey: 'fixture',
      models: [{ id: 'acm-fixture', name: 'Fixture' }],
    } } }));

    async function prompt(profileName, message) {
      const selected = profileName ? ['--env', profileName] : [];
      const child = spawn(process.execPath, [cli, ...selected, '--', 'pi', '--offline', '--no-mcp', '--no-session',
        '--model', 'fixture/acm-fixture', '-p', '--', message], { cwd, env, timeout: 15000 });
      child.stdin.end();
      child.stdout.resume();
      let stderr = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', data => { stderr += data; });
      const [code] = await once(child, 'close');
      assert.equal(code, 0, stderr);
    }

    await Promise.all([prompt('auto', 'probe-auto'), prompt('manual', 'probe-manual'),
      prompt('manual', `/skill:${id} probe-invoke`), prompt('off', `/skill:${id} probe-off`)]);
    await prompt(undefined, 'probe-common');
    assert.deepEqual(requests.get('auto'), { name: true, description: true, body: false });
    assert.deepEqual(requests.get('manual'), { name: false, description: false, body: false });
    assert.deepEqual(requests.get('invoke'), { name: false, description: false, body: true });
    for (const tag of ['off', 'common']) assert.deepEqual(requests.get(tag), { name: false, description: false, body: false });
    assert.equal(fs.readFileSync(skill, 'utf8'), content);
  });
