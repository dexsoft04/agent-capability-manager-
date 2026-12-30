import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { resolveSelection } from '../core/config.mjs';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/acm.mjs', import.meta.url));
const linux = { skip: process.platform !== 'linux' };

test('portable Hook and MCP requirements have the same logical selection on Linux and Windows', () => {
  const policy = { version: 2, mcp: { disabled: ['editor'] }, hooks: { enabled: ['audit'] },
    acmProfiles: { sample: { mcp: { required: ['editor'] }, hooks: { required: ['audit'] } } } };
  for (const platform of ['linux', 'win32']) {
    const { assembly } = resolveSelection(policy, { version: 1, platform }, { platform, engine: 'pi', acmProfile: 'sample' });
    assert.deepEqual(assembly.mcp, [{ id: 'editor', mode: 'enabled', required: true }]);
    assert.deepEqual(assembly.hooks.selection, [{ id: 'audit', mode: 'enabled', required: true }]);
  }
});

test('the native Linux entries preserve cwd and argv and report unmapped selections', linux, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-daily-native-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (relative, content) => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, content, { mode: 0o600 });
    return file;
  };
  const home = path.join(root, 'home'), cwd = path.join(root, 'unregistered');
  fs.mkdirSync(home, { mode: 0o700 });
  fs.mkdirSync(cwd);
  fs.mkdirSync(path.join(cwd, '.git'));
  put('acm/config.toml', 'version=2\n');
  put('acm/profiles/custom.toml', '[mcp]\nenabled=["selected-mcp"]\n');
  put('acm/profiles/required.toml', '[mcp]\nrequired=["selected-mcp"]\n[hooks]\nrequired=["session-audit"]\n');
  put('acm/profiles/projected.toml', '[mcp]\nrequired=["fixture-service"]\n');
  put('acm/profiles/native-hook.toml', '[hooks]\nrequire_native=true\n');
  put('acm/profiles/guide.toml', '[rules]\nfile="AGENTS.md"\n');
  put('acm/profiles/unrelated.toml', 'invalid=true\n');
  const guide = put('guidance/AGENTS.md', 'Isolated guidance.\n');
  const command = put('fixture-service', '#!/bin/sh\nexit 0\n');
  fs.chmodSync(command, 0o700);
  put('mcp/config.toml', `[mcp_servers.fixture-service]\ncommand=${JSON.stringify(command)}\nenv_vars=["FIXTURE_TOKEN"]\n`);
  const commandHash = createHash('sha256').update(fs.readFileSync(command)).digest('hex');
  const entries = ['pi', 'claude'].map(engine => {
    const version = engine === 'pi' ? '1.11.0' : '2.1.356 (Claude Code)';
    put(`bindings/linux-${engine}.toml`, `version=1\nengine_version="${version.split(' ')[0]}"\n[mcp.fixture-service]\ncommand_sha256="${commandHash}"\n`);
    const stub = put(`${engine}.mjs`, `
      import fs from 'node:fs';
      import { pathToFileURL } from 'node:url';
      const args = process.argv.slice(2);
      if (args[0] === '--version') console.log(${JSON.stringify(version)});
      else {
        const separator = args.indexOf('--');
        const options = separator < 0 ? args : args.slice(0, separator);
        const flag = options.indexOf(${JSON.stringify(engine === 'pi' ? '--extension' : '--mcp-config')});
        const staged = flag >= 0 && args[flag + 1].includes('/acm-native-')
          ? [fs.readFileSync(args[flag + 1], 'utf8')] : [];
        if (args.includes('fixture-prompt-shape')) {
          const extension = await import(pathToFileURL(args[flag + 1]));
          let handler;
          extension.default({ on: (_name, fn) => { handler = fn; } });
          const legacy = { systemPrompt: 'Native instructions.', systemPromptOptions: { skills: [], contextFiles: [] } };
          const modern = { systemPromptOptions: { skills: [], contextFiles: [], sections: {} } };
          const legacyResult = handler(legacy);
          handler(modern);
          legacy.systemPromptOptions.contextFiles.push({ path: ${JSON.stringify(guide)} });
          console.log(JSON.stringify({ legacyResult, modern: modern.systemPromptOptions.sections, deduplicated: !handler(legacy) }));
        } else console.log(JSON.stringify([process.cwd(), process.env.HOME, args, ...staged]));
      }
    `);
    return `[engines.${engine}]\nexecutable=${JSON.stringify(process.execPath)}\nnodeEntry=${JSON.stringify(stub)}\n`;
  });
  put('acm/device.toml', 'version=1\nplatform="linux"\n[roots]\n' +
    `mcp=${JSON.stringify(path.join(root, 'mcp'))}\nsession-bindings=${JSON.stringify(path.join(root, 'bindings'))}\n` +
    `rules=${JSON.stringify(path.dirname(guide))}\n` + entries.join('\n'));
  const env = { HOME: home, TMPDIR: root, ACM_CONFIG_DIR: path.join(root, 'acm'), PATH: process.env.PATH,
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false' };
  const invoke = (...argv) => spawnSync(process.execPath, [cli, ...argv], { cwd, env, encoding: 'utf8' });
  for (const engine of ['pi', 'claude']) {
    const args = ['-p', '--', 'Native --env value', '', '"quoted"'];
    const common = invoke('--', engine, ...args);
    assert.equal(common.status, 0, common.stderr);
    assert.deepEqual(JSON.parse(common.stdout), [cwd, home, args]);
    assert.equal(common.stderr, '');
    if (engine === 'pi') {
      const compatibility = invoke('--env', 'guide', '--', 'pi', 'fixture-prompt-shape');
      assert.equal(compatibility.status, 0, compatibility.stderr);
      assert.deepEqual(JSON.parse(compatibility.stdout), {
        legacyResult: { systemPrompt: 'Native instructions.\n\nIsolated guidance.\n' },
        modern: { acm_rules: 'Isolated guidance.\n' },
        deduplicated: true,
      });
    }
    const named = invoke('--env', 'custom', '--', engine, ...args);
    assert.equal(named.status, 0, named.stderr);
    assert.deepEqual(JSON.parse(named.stdout), [cwd, home, args]);
    assert.equal(named.stderr, '');
    const namedPreview = invoke('preview', '--engine', engine, '--env', 'custom', '--json');
    assert.equal(namedPreview.status, 0, namedPreview.stderr);
    assert.deepEqual(JSON.parse(namedPreview.stdout).mcp.map(({ id }) => id), ['selected-mcp']);
    const hookPreview = invoke('preview', '--json', '--engine', engine, '--env', 'native-hook');
    assert.equal(hookPreview.status, 0, hookPreview.stderr || hookPreview.stdout);
    const nativeHookView = JSON.parse(hookPreview.stdout);
    assert.equal(nativeHookView.nativeHookDiscovery, 'preserved');
    assert.deepEqual(nativeHookView.hooks, []);
    assert.deepEqual(nativeHookView.issues, []);
    const nativeHookLaunch = invoke('--env', 'native-hook', '--', engine, ...args);
    assert.equal(nativeHookLaunch.status, 0, nativeHookLaunch.stderr);
    assert.deepEqual(JSON.parse(nativeHookLaunch.stdout), [cwd, home, args]);
    const preservingOptions = engine === 'pi' ? ['--no-skills', '--no-mcp'] : ['--disable-slash-commands', '--strict-mcp-config', '--mcp-config=servers.json'];
    for (const option of preservingOptions) {
      const retained = invoke('--env', 'native-hook', '--', engine, option, ...args);
      assert.equal(retained.status, 0, retained.stderr);
      assert.deepEqual(JSON.parse(retained.stdout), [cwd, home, [option, ...args]]);
    }
    const changingOptions = engine === 'pi'
      ? [['--extension', 'another.mjs'], ['-ne'], ['--agent-dir', 'other'], ['--no-approve'], ['--resume']]
      : [['--settings=other.json'], ['--setting-sources=project'], ['--bare'], ['--plugin-dir=other'], ['--worktree=other']];
    for (const options of changingOptions) {
      const launched = invoke('--env', 'native-hook', '--', engine, ...options, ...args);
      assert.equal(launched.status, 0, launched.stderr);
      assert.deepEqual(JSON.parse(launched.stdout), [cwd, home, [...options, ...args]]);
    }
    const positional = ['--', ...changingOptions.flat()];
    const retained = invoke('--env', 'native-hook', '--', engine, ...positional);
    assert.equal(retained.status, 0, retained.stderr);
    assert.deepEqual(JSON.parse(retained.stdout), [cwd, home, positional]);
    assert.equal(invoke('--env', 'native-hook', '--', engine, '--version').status, 0);
    const preview = invoke('preview', '--json', '--engine', engine, '--env', 'required');
    assert.equal(preview.status, 0);
    const required = JSON.parse(preview.stdout);
    assert.deepEqual(required.mcp.map(({ id, required }) => [id, required]), [['selected-mcp', true]]);
    assert.equal(required.issues.length, 2);
    const partial = invoke('--env', 'required', '--', engine, ...args);
    assert.equal(partial.status, 0, partial.stderr);
    assert.deepEqual(JSON.parse(partial.stdout), [cwd, home, args]);
    const projected = invoke('--env', 'projected', '--', engine, ...args);
    assert.equal(projected.status, 0, projected.stderr);
    const [, , argv, content] = JSON.parse(projected.stdout);
    assert.ok(!content.includes('FIXTURE_TOKEN'));
    const flagIndex = argv.indexOf(engine === 'pi' ? '--extension' : '--mcp-config');
    assert.ok(flagIndex >= 0);
    if (engine === 'pi') {
      assert.ok(content.includes('pi.registerMcpServer'));
      assert.ok(content.includes(command));
    } else assert.deepEqual(JSON.parse(content), { mcpServers: { 'fixture-service': { command } } });
    assert.equal(fs.existsSync(argv[flagIndex+1]), false);
    const projectMcp = put(engine === 'pi' ? 'unregistered/.pi/mcp.json' : 'unregistered/.mcp.json',
      '{"mcpServers":{"fixture_service":{"command":"independent-fixture"}}}');
    const conflict = invoke('preview', '--json', '--engine', engine, '--env', 'projected');
    assert.equal(conflict.status, 0);
    assert.deepEqual(JSON.parse(conflict.stdout).mcp[0].nativeScopes, ['project']);
    fs.unlinkSync(projectMcp);
    if (engine === 'claude') {
      fs.symlinkSync(guide, path.join(cwd, 'CLAUDE.md'));
      const matchingGuide = invoke('preview', '--json', '--engine', engine, '--env', 'guide');
      assert.equal(matchingGuide.status, 0, matchingGuide.stderr);
      assert.equal(JSON.parse(matchingGuide.stdout).rules.status, 'native-candidate');
      const reusedGuide = invoke('--env', 'guide', '--', engine, ...args);
      assert.equal(reusedGuide.status, 0, reusedGuide.stderr);
      assert.deepEqual(JSON.parse(reusedGuide.stdout), [cwd, home, args]);
      assert.equal(reusedGuide.stderr, '');
      const stub = path.join(root, 'claude.mjs');
      const oldSource = fs.readFileSync(stub, 'utf8');
      fs.writeFileSync(stub, oldSource.replace('2.1.356', '2.1.357'));
      const mismatched = invoke('--env', 'projected', '--', engine, ...args);
      assert.equal(mismatched.status, 0, mismatched.stderr);
      const match = path.join(root, 'bindings/linux-claude.toml');
      fs.writeFileSync(match, fs.readFileSync(match, 'utf8').replace('2.1.356', '2.1.357'));
      const ready = invoke('doctor', '--engine', engine, '--env', 'projected', '--json');
      assert.equal(ready.status, 0, ready.stderr);
      assert.deepEqual(JSON.parse(ready.stdout).installed, { version: '2.1.357', compatible: true });
      assert.equal(invoke('--env', 'projected', '--', engine, ...args).status, 0);
      fs.writeFileSync(stub, oldSource.replace('2.1.356', '2.1.358'));
      const git = path.join(root, 'primary/.git');
      const registration = path.join(git, 'worktrees/fixture');
      const pointer = put('linked-fixture/.git', 'gitdir: ' + registration + '\n');
      put('primary/.git/worktrees/fixture/commondir', '../..\n');
      const backlink = put('primary/.git/worktrees/fixture/gitdir', pointer + '\n');
      const linked = () => {
        const result = spawnSync(process.execPath, [cli, 'preview', '--json', '--engine', 'claude', '--env', 'projected'],
          { cwd: path.dirname(pointer), env, encoding: 'utf8' });
        assert.equal(result.status, 0, result.stderr);
        return JSON.parse(result.stdout).mcp[0];
      };
      assert.equal(linked().status, 'session-mcp-configured');
      const mainMcp = put('primary/.mcp.json', '{"mcpServers":{"fixture_service":{"command":"primary-fixture"}}}');
      assert.equal(linked().status, 'session-mcp-configured');
      assert.match(linked().nativeNote, /outside this Claude worktree scope/);
      fs.unlinkSync(mainMcp);
      const linkedMcp = put('linked-fixture/.mcp.json', '{"mcpServers":{"fixture_service":{"command":"linked-fixture"}}}');
      assert.deepEqual(linked().nativeScopes, ['project']);
      fs.unlinkSync(linkedMcp);
      fs.writeFileSync(backlink, path.join(root, 'unrelated/.git') + '\n');
      assert.equal(linked().status, 'native-unverified');
      fs.unlinkSync(pointer);
      fs.writeFileSync(stub, oldSource.replace('2.1.356', '2.1.357'));
      const unreadableState = put('home/.claude.json', 'Not a valid state file.');
      const unset = { ...env };
      delete unset.ENABLE_CLAUDEAI_MCP_SERVERS;
      const unverified = spawnSync(process.execPath, [cli, 'preview', '--json', '--engine', engine, '--env', 'projected'],
        { cwd, env: unset, encoding: 'utf8' });
      assert.equal(unverified.status, 0);
      assert.match(JSON.parse(unverified.stdout).mcp[0].reason, /native configuration names JSON/);
      fs.unlinkSync(unreadableState);
    }
    const binding = path.join(root, `bindings/linux-${engine}.toml`);
    const hook = engine === 'pi'
      ? put('home/.pi/agent/extensions/native-audit.mjs', 'export default function () {}\n')
      : put('home/.claude/settings.json', JSON.stringify({ hooks: { SessionStart: [{
        hooks: [{ type: 'command', command: '/usr/bin/true' }],
      }] } }));
    const hookTarget = engine === 'pi' ? 'extension="native-audit.mjs"' : 'event="SessionStart"\ngroup=0\nhandler=0';
    const inPlace = invoke('--env', 'native-hook', '--', engine, ...args);
    assert.equal(inPlace.status, 0, inPlace.stderr);
    assert.deepEqual(JSON.parse(inPlace.stdout), [cwd, home, args]);
    fs.appendFileSync(binding, `\n[hooks.audit]\n${hookTarget}\nsha256="${createHash('sha256').update(fs.readFileSync(hook)).digest('hex')}"\n`);
    put('acm/profiles/native-hook.toml', '[hooks]\nrequire_native=true\nenabled=["audit"]\n');
    const verifiedHook = invoke('preview', '--json', '--engine', engine, '--env', 'native-hook');
    assert.equal(verifiedHook.status, 0, verifiedHook.stderr || verifiedHook.stdout);
    assert.equal(JSON.parse(verifiedHook.stdout).hooks[0].status, 'native-hook-matched');
    assert.equal(invoke('--env', 'native-hook', '--', engine, ...args).status, 0);
    const redirected = invoke('--env', 'native-hook', '--', engine,
      engine === 'pi' ? '--extension' : '--settings', 'another-native-source', ...args);
    assert.equal(redirected.status, 0, redirected.stderr);
    assert.deepEqual(JSON.parse(redirected.stdout), [cwd, home,
      [engine === 'pi' ? '--extension' : '--settings', 'another-native-source', ...args]]);
    const native = engine === 'pi'
      ? ['--mode', 'rpc', '--extension', 'orca-background-work.ts', '--future-pi-flag=kept']
      : ['--print', '--settings=another-native-source', '--future-claude-flag=kept'];
    const sourcePreview = invoke('preview', '--json', '--engine', engine, '--env', 'native-hook', '--', ...native);
    assert.equal(sourcePreview.status, 0, sourcePreview.stderr);
    const annotated = JSON.parse(sourcePreview.stdout).nativeArguments;
    assert.equal(annotated.mode, engine === 'pi' ? 'rpc' : 'print');
    assert.equal(annotated.sources[0].option, engine === 'pi' ? '--extension' : '--settings');
    const sourceLaunch = invoke('--env', 'native-hook', '--', engine, ...native);
    assert.equal(sourceLaunch.status, 0, sourceLaunch.stderr);
    assert.deepEqual(JSON.parse(sourceLaunch.stdout), [cwd, home, native]);
    put('acm/profiles/native-hook.toml', '[hooks]\nrequire_native=true\n');
    assert.equal(invoke('--env', 'missing', '--', engine).status, 2);
  }
});
