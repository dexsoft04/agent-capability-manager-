import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/acm.mjs', import.meta.url));
const linux = { skip: process.platform !== 'linux' };

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-claude-session-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (relative, content, mode = 0o600) => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, content, { mode });
    return file;
  };
  const home = path.join(root, 'home');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { mode: 0o700 });
  fs.mkdirSync(project, { mode: 0o700 });
  const policy = path.join(root, 'policy');
  const stub = put('claude-fixture.mjs', `
    import fs from 'node:fs';
    import path from 'node:path';
    const args = process.argv.slice(2);
    const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
    if (args[0] === '--version') console.log('2.1.358 (Claude Code)');
    else {
      const plugin = process.env.CLAUDE_CODE_PLUGIN_DIRS?.split(path.delimiter).at(-1);
      const skill = plugin && path.join(plugin, 'skills/sample/SKILL.md');
      const agentFile = option('--agents') && fs.existsSync(option('--agents')) ? option('--agents') : undefined;
      const pluginRole = plugin && path.join(plugin, 'agents/read_probe.md');
      console.log(JSON.stringify({ args, agents: option('--agents') && JSON.parse(agentFile ? fs.readFileSync(agentFile, 'utf8') : option('--agents')),
        agentFile, mode: agentFile && (fs.statSync(agentFile).mode & 0o777),
        pluginRole: pluginRole && fs.existsSync(pluginRole) ? fs.readFileSync(pluginRole, 'utf8') : undefined,
        skills: skill && fs.existsSync(skill) ? fs.readFileSync(skill, 'utf8') : undefined,
        settings: option('--settings') && JSON.parse(fs.readFileSync(option('--settings'), 'utf8')),
        mcp: option('--mcp-config') && JSON.parse(fs.readFileSync(option('--mcp-config'), 'utf8')),
      }));
    }
  `);
  const server = put('mcp-executable', '#!/bin/sh\nexit 0\n', 0o700);
  const hash = createHash('sha256').update(fs.readFileSync(server)).digest('hex');
  put('policy/config.toml', 'version=2\n');
  put('policy/profiles/selected.toml', '[subagents]\nenabled=["read_probe","write_probe"]\n[mcp]\nenabled=["sample-service"]\n');
  put('policy/profiles/manual.toml', '[skills]\nexplicit=["sample"]\n');
  put('policy/profiles/auto.toml', '[skills]\nvisible=["sample"]\n');
  put('policy/profiles/disabled.toml', '[skills]\ndisabled=["sample"]\n');
  put('agents/different-filename.toml', 'name="read_probe"\ndescription="Read fixture"\nmodel="codex-model"\n' +
    'model_reasoning_effort="high"\nsandbox_mode="read-only"\ndeveloper_instructions="Read only fixture"\n');
  put('agents/write.toml', 'name="write_probe"\ndescription="Write fixture"\nsandbox_mode="workspace-write"\ndeveloper_instructions="Rewrite fixture"\n');
  put('bindings/linux-claude.toml', `version=1\n[mcp.sample-service]\ncommand_sha256="${hash}"\n`);
  put('mcp/config.toml', `[mcp_servers.sample-service]\ncommand=${JSON.stringify(server)}\n`);
  put('device.toml', 'version=1\nplatform="linux"\n[roots]\n' +
    Object.entries({ subagents: 'agents', mcp: 'mcp', 'session-bindings': 'bindings', 'skills-personal': 'skills' })
      .map(([key, dir]) => `${key}=${JSON.stringify(path.join(root, dir))}\n`).join('') +
    `[engines.claude]\nexecutable=${JSON.stringify(process.execPath)}\nnodeEntry=${JSON.stringify(stub)}\n`);
  const env = { HOME: home, PATH: process.env.PATH, ACM_CONFIG_DIR: policy, ACM_DEVICE_FILE: path.join(root, 'device.toml'),
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  function invoke(cwd, ...args) {
    const p = spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: 'utf8' });
    assert.equal(p.status, 0, p.stderr || p.stdout);
    return JSON.parse(p.stdout);
  }
  const launch = (cwd, ...args) => invoke(cwd, ...args);
  const preview = (cwd, profile = 'selected') => invoke(cwd, 'preview', '--json', '--engine', 'claude', '--env', profile);
  return { env, project, put, root, preview, launch, stub };
}

test('Claude offers native tool-filtered review roles and explains unrepresentable write scope', linux, t => {
  const { project, put, preview, launch } = fixture(t);
  const roles = preview(project).subagents;
  assert.deepEqual(roles.map(({ id, status }) => [id, status]), [
    ['read_probe', 'session-role-read-only'], ['write_probe', 'unverified'],
  ], JSON.stringify(roles));
  assert.match(roles[1].reason, /workspace-write boundary/);
  const selected = launch(project, '--env', 'selected', '--', 'claude', '-p', '--', '--agents');
  assert.deepEqual(selected.agents, { read_probe: {
    description: 'Read fixture', prompt: 'Read only fixture', model: 'inherit', tools: ['Read', 'Glob', 'Grep'], effort: 'high',
  } });
  assert.equal(selected.mode, 0o600);
  assert.equal(fs.existsSync(selected.agentFile), false);
  assert.deepEqual(selected.args.slice(-2), ['--', '--agents']);
  const interactive = launch(project, '--env', 'selected', '--', 'claude');
  assert.equal(interactive.agents, undefined);
  assert.match(interactive.pluginRole, /tools: \["Read","Glob","Grep"\]/);
  assert.equal(launch(project, '--', 'claude').agents, undefined);
  const caller = { delegated: { description: 'caller', prompt: 'caller' } };
  assert.deepEqual(launch(project, '--env', 'selected', '--', 'claude', '--agents', JSON.stringify(caller)).agents, caller);
  const namesake = put('project/.claude/agents/another-name.md', '---\nname: read_probe\ndescription: Project role\n---\nProject only.');
  assert.deepEqual(preview(project).subagents[0].sources, [{ scope: 'project', file: namesake }]);
  assert.equal(launch(project, '--env', 'selected', '--', 'claude', '-p').agents, undefined);
  assert.equal(launch(project, '--env', 'selected', '--', 'claude').pluginRole, undefined);
});

test('Claude linked MCP follows native scope and declines unverified runtime or Git metadata', linux, t => {
  const { root, project, put, preview, launch, env, stub } = fixture(t);
  function git(...args) {
    const p = spawnSync('git', args, { cwd: project, env, encoding: 'utf8' });
    assert.equal(p.status, 0, p.stderr);
  }
  git('init', '-q');
  git('-c', 'user.email=fixture@example.invalid', '-c', 'user.name=ACM', 'commit', '-qm', 'fixture', '--allow-empty');
  const linked = path.join(root, 'linked');
  git('worktree', 'add', '-q', '--detach', linked);
  const mcp = preview(linked).mcp[0];
  assert.equal(mcp.status, 'session-mcp-configured', mcp.reason);
  assert.deepEqual(Object.keys(launch(linked, '--env', 'selected', '--', 'claude').mcp.mcpServers), ['sample-service']);
  const script = fs.readFileSync(stub, 'utf8');
  fs.writeFileSync(stub, script.replace('2.1.358', '2.1.357'));
  const older = launch(linked, '--env', 'selected', '--', 'claude', '-p');
  assert.equal(older.agents, undefined);
  assert.equal(older.mcp, undefined);
  fs.writeFileSync(stub, script);
  const nativeMcp = '{"mcpServers":{"sample-service":{"command":"/bin/false"}}}';
  const mainOnly = put('project/.mcp.json', nativeMcp);
  assert.deepEqual(preview(linked).mcp[0].nativeScopes, ['main-checkout-candidate']);
  assert.match(preview(linked).mcp[0].reason, /native activation has not been verified/);
  const external = put('linked/.mcp.json', nativeMcp);
  assert.deepEqual(preview(linked).mcp[0].nativeScopes, ['project', 'main-checkout-candidate']);
  assert.equal(launch(linked, '--env', 'selected', '--', 'claude').mcp, undefined);
  fs.unlinkSync(external);
  fs.unlinkSync(mainOnly);
  put('home/.claude.json', JSON.stringify({ projects: { [project]: { mcpServers: { 'sample-service': {} } } } }));
  assert.deepEqual(preview(linked).mcp[0].nativeScopes, ['project-local']);
  put('project/.claude/agents/project.md', '---\nname: read_probe\ndescription: Main checkout role\n---\nMain');
  assert.equal(preview(linked).subagents[0].status, 'native-role-preserved');
  put('project/.git/worktrees/linked/gitdir', path.join(root, 'other/.git'));
  assert.equal(preview(linked).mcp[0].status, 'native-unverified');
  assert.match(preview(linked).mcp[0].reason, /reciprocal/);
  assert.equal(launch(linked, '--env', 'selected', '--', 'claude', '-p').agents, undefined);
});

test('Claude preserves native skill invocation flags and scoped settings when applying Manual', linux, t => {
  const { project, root, put, preview, launch } = fixture(t);
  const frontmatter = '---\nname: sample\ndescription: Stable description\nargument-hint: "[item]"\n';
  const source = put('skills/sample/SKILL.md', frontmatter + 'disable-model-invocation: false\n---\nBody\n');
  const selected = () => launch(project, '--env', 'manual', '--', 'claude');
  assert.match(selected().skills, /disable-model-invocation: true/);
  assert.match(selected().skills, /argument-hint: "\[item\]"/);
  assert.match(fs.readFileSync(source, 'utf8'), /disable-model-invocation: false/);
  put('skills/sample/SKILL.md', frontmatter + 'user-invocable: false\n---\nBody\n');
  assert.equal(preview(project, 'auto').skills[0].status, 'session-addition');
  assert.equal(preview(project, 'auto').skills[0].command, undefined);
  assert.equal(preview(project, 'manual').skills[0].status, 'unverified');
  assert.equal(selected().skills, undefined);
  put('skills/sample/SKILL.md', frontmatter + '---\nBody\n');
  fs.mkdirSync(path.join(root, 'home/.claude/skills'), { recursive: true, mode: 0o700 });
  fs.symlinkSync(path.dirname(source), path.join(root, 'home/.claude/skills/sample'));
  assert.deepEqual(selected().settings.skillOverrides, { sample: 'user-invocable-only' });
  put('home/.claude/settings.json', '{"skillOverrides":{"sample":"off"}}');
  assert.equal(selected().settings, undefined);
  assert.equal(preview(project, 'manual').skills[0].status, 'unverified');
});
