import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { previewTable } from '../core/cli-preview.mjs';
import { textWidth } from '../core/terminal-text.mjs';

const cli = process.env.ACM_HELP_TEST_ENTRY ?? fileURLToPath(new URL('../bin/acm.mjs', import.meta.url));

test('preview columns wrap wide text and long IDs without dropping content', () => {
  const id = 'very-long-skill-id-for-an-installation-with-many-subsystem-workflows';
  const mixed = '用工具检查多语言项目的配置和上下文是否一致，并保留字段值。 Review findings and verify configuration.';
  const rows = [['third-party', id, 'explicit', mixed], ['self', 'plain', 'visible', 'English description.']];
  for (const width of [80, 120]) {
    const [header, ...lines] = previewTable('Skill', rows, width);
    assert.match(header, /^Source +Skill +Mode +Description$/);
    assert.ok(lines.every(line => textWidth(line) <= width));
    const skillStart = header.indexOf('Skill');
    const modeStart = header.indexOf('Mode');
    const start = header.indexOf('Description');
    const first = lines.slice(0, -1);
    assert.equal(first.map(line => line.slice(skillStart, modeStart).trim()).join(''), id);
    assert.equal(first.map(line => line.slice(start).replaceAll(' ', '')).join(''), mixed.replaceAll(' ', ''));
    assert.equal(lines.at(-1).slice(start), 'English description.');
    assert.doesNotMatch(lines.join('\n'), /\n[-─]+\n|\|/);
  }
  const narrow = previewTable('Skill', rows, 32);
  assert.ok(narrow.every(line => textWidth(line) <= 32));
  assert.match(narrow.join('\n'), /English description\./);
});

test('public help and read-only JSON modes work through the CLI with a zero-config home', t => {
  const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'acm-help-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = {
    HOME: home, USERPROFILE: home, LOCALAPPDATA: home, XDG_CONFIG_HOME: path.join(home, 'config'),
    PATH: path.dirname(process.execPath) + path.delimiter + (process.platform === 'win32' ? process.env.PATH : '/usr/bin:/bin'),
    ...(process.platform === 'win32' && { SystemRoot: process.env.SystemRoot }),
  };
  const invoke = (...args) => process.env.ACM_HELP_TEST_ENTRY
    ? spawnSync(cli, args, { cwd: home, env, encoding: 'utf8' })
    : spawnSync(process.execPath, [cli, ...args], { cwd: home, env, encoding: 'utf8' });
  const readJson = (args, status = 0) => {
    const result = invoke(...args);
    assert.equal(result.status, status, result.stderr || result.stdout);
    assert.equal(result.stderr, '');
    return JSON.parse(result.stdout);
  };
  const error = (args, code, status = 2) => {
    const result = invoke(...args);
    assert.equal(result.status, status, result.stderr);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr.trim().split('\n').length, 1);
    assert.equal(JSON.parse(result.stderr).error.code, code);
  };
  const root = readJson(['--help', '--json']);
  assert.equal(root.schemaVersion, 1);
  assert.equal(root.name, 'acm');
  const version = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  if (!process.env.ACM_HELP_TEST_ENTRY) assert.equal(invoke('--version').stdout.trim(), version);
  const quickStart = invoke('--help').stdout;
  assert.match(quickStart, /Agent Capability Manager/);
  assert.match(quickStart, /acm init \[--env NAME\].*\n  acm\s+See the current project selection.*\n  acm -- codex/);
  assert.match(quickStart, /set ACM_ENVS=NAME in \.env/);
  assert.doesNotMatch(quickStart, /\b(?:apply|export|import|check|desc|remove|doctor|registry|preview|rollback)\b/);
  const advanced = invoke('--help', '--advanced').stdout;
  assert.match(advanced, /^Daily\n[\s\S]+^Configuration\n[\s\S]+^Transfer\n[\s\S]+^Diagnostics\n/m);
  assert.doesNotMatch(advanced, /^(Usage|Examples|Parameters)$/m);
  assert.equal(invoke('--help', '--all').stdout, advanced);
  assert.deepEqual(readJson(['--json', '-h']), root);
  for (const flag of ['--porcelain', '--porcelain=v1', '--porcelain=1']) {
    assert.deepEqual(readJson(['--help', flag]), root);
    assert.deepEqual(readJson(['list', flag]), { profiles: [], envs: [] });
  }
  const names = ['init', 'help', 'list', 'desc', 'check', 'preview', 'registry', 'resolve', 'doctor', 'diff', 'asset-path',
    'apply', 'remove', 'export', 'import', 'undo-import', 'install', 'update', 'link-skill', 'rollback', 'run'];
  assert.deepEqual(root.commands.map(({ name }) => name).sort(), names.sort());
  for (const { name, summary } of root.commands) {
    const page = readJson([name, '--help', '--json']);
    assert.equal(page.name, name);
    assert.equal(page.summary, summary);
    assert.equal(typeof page.readOnly, 'boolean');
    assert.ok(page.usage.length && page.parameters.length && page.examples.length);
    const human = invoke(name, '--help');
    assert.equal(human.status, 0, human.stderr);
    assert.ok(human.stdout.includes(summary));
    for (const example of page.examples) assert.ok(human.stdout.includes(example));
    assert.deepEqual(readJson(['help', name, '--json']), page);
  }
  assert.equal(readJson(['describe', '--help', '--json']).name, 'desc');
  const previewHelp = readJson(['preview', '--help', '--json']);
  assert.deepEqual(root.planned, []);
  assert.deepEqual(previewHelp.planned, root.planned);
  assert.deepEqual(previewHelp.features, root.features);
  const [dotenv] = root.features;
  assert.equal(dotenv.status, 'supported');
  assert.equal(dotenv.task, '251');
  assert.deepEqual(dotenv.selectionPrecedence, ['cli', 'dotenv', 'process']);
  assert.deepEqual(dotenv.outputFields.map(({ name }) => name), ['selection.envs', 'selection.dotenvPath', 'selection.conflicts', 'launchVariables']);
  assert.deepEqual(previewHelp.outputFields, [
    { name: 'context.env', aliases: [{ name: 'context.acmProfile', deprecated: true }] }, ...dotenv.outputFields,
  ]);
  assert.ok(dotenv.parameters[0].repeatable);
  assert.equal(dotenv.exitCodes[0].code, 2);
  assert.equal(root.parameters.find(({ name }) => name === '--env').repeatable, true);
  assert.deepEqual(root.parameters.find(({ name }) => name === '--env').aliases, []);
  assert.deepEqual(root.exitCodes.map(({ code }) => code), [0, 2, 2, 2, 126, 127, null]);
  assert.deepEqual(readJson(['list', '--json']), { profiles: [], envs: [] });
  assert.equal(readJson(['preview', '--json']).executionAllowed, false);
  for (const engine of ['codex', 'pi', 'claude']) {
    assert.deepEqual(readJson(['preview', '--engine', engine, '--json']), readJson(['preview', '--engine', engine, '--porcelain=v1']));
    assert.match(invoke('preview', '--engine', engine).stdout, /^Env +common/m);
  }
  assert.equal(readJson(['resolve', '--simulate', '--json']).simulation, true);
  assert.deepEqual(readJson(['registry', '--json']).envs, []);
  assert.equal(readJson(['remove', 'unknown', '--dry-run', '--json']).status, 'unchanged');
  error(['preview', '--incorrect', '--json'], 'USAGE');
  error(['preview', '--porcelain=v2'], 'USAGE');
  error(['preview', '--json', '--porcelain=v1'], 'USAGE');
  error(['help', 'missing', '--json'], 'USAGE');
  error(['preview', '--env', 'missing', '--json'], 'ACM_PROFILE_SOURCE');
  error(['preview', '--env', 'missing,second', '--json'], 'ACM_PROFILE_SOURCE');
  error(['preview', '--env', 'missing', '--env', 'second', '--json'], 'ACM_PROFILE_SOURCE');
  error(['desc', 'missing', '--json'], 'PORTABLE_CONFIG');
  error(['check', 'missing', '--json'], 'PORTABLE_CONFIG');
  error(['asset-path', '--kind', 'personal', '--id', 'example', '--json', '--device', path.join(home, 'missing.toml')], 'CONFIG_TOML');
  error(['--', 'acm-missing-program'], 'PROGRAM_NOT_FOUND', 127);
  assert.deepEqual(readJson(['--', process.execPath, '-e',
    'console.log(JSON.stringify(process.argv.slice(1))); process.exitCode = 31', '--', '--help', '--json', '--porcelain=v2'], 31),
  ['--help', '--json', '--porcelain=v2']);
  assert.deepEqual(fs.readdirSync(home), []);

  const profiles = path.join(home, '.agents/acm/profiles');
  fs.mkdirSync(profiles, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(profiles, 'example.toml'), '[skills]\nvisible = ["missing-skill"]\n', { mode: 0o600 });
  const checked = readJson(['check', 'example', '--json'], 2);
  assert.equal(checked.status, 'incomplete');
  assert.deepEqual(checked.verdict, { basis: 'local-launch', status: 'incomplete' });
  assert.match(invoke('check', 'example').stdout, /missing-skill/);
  const selected = readJson(['preview', '--env', 'example', '--json']);
  assert.equal(selected.context.env, 'example');
  for (const option of ['--acm-profile', '--profile', '--project', '--role']) {
    error(['preview', '--json', option, 'example'], 'USAGE');
  }
  assert.equal(readJson(['desc', 'example', '--json']).name, 'example');
  for (const [args, pattern] of [[['desc', 'example'], /^Env example/], [['registry'], /^Envs 1/]]) {
    const { stdout } = invoke(...args);
    assert.match(stdout, pattern);
    assert.ok(stdout.trim().split('\n').length <= 25);
    assert.doesNotMatch(stdout, /^\s*\{/);
  }
});

test('init templates, the current selection, and the default Skill list work together', t => {
  const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'acm-start-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = {
    HOME: home, USERPROFILE: home, LOCALAPPDATA: home, XDG_CONFIG_HOME: path.join(home, 'config'),
    PATH: path.dirname(process.execPath) + path.delimiter + (process.platform === 'win32' ? process.env.PATH : '/usr/bin:/bin'),
    ...(process.platform === 'win32' && { SystemRoot: process.env.SystemRoot }),
  };
  const invoke = (...args) => process.env.ACM_HELP_TEST_ENTRY
    ? spawnSync(cli, args, { cwd: home, env, encoding: 'utf8' })
    : spawnSync(process.execPath, [cli, ...args], { cwd: home, env, encoding: 'utf8' });
  const ok = (...args) => {
    const result = invoke(...args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    return result.stdout;
  };
  const start = ok();
  const next = /\nNext\n  acm init\n  acm list\n  acm -- codex\n$/;
  assert.match(start, /^\.env none · env none\nLocal envs none\n/);
  assert.match(start, next);
  assert.deepEqual(fs.readdirSync(home), []);
  for (const args of [['demo'], ['--env'], ['--env', 'demo,other'], ['--env', 'demo', '--env', 'other']]) {
    const result = invoke('init', ...args, '--json');
    assert.equal(result.status, 2);
    assert.equal(JSON.parse(result.stderr).error.code, 'USAGE');
  }
  assert.deepEqual(fs.readdirSync(home), []);

  const named = JSON.parse(ok('init', '--env', 'demo', '--porcelain=v1'));
  const create = named.common;
  assert.equal(create.status, 'created');
  assert.equal(create.path, path.join(home, '.agents/acm/config.toml'));
  assert.equal(named.path, path.join(named.profiles, 'demo.toml'));
  for (const file of [create.path, named.path]) {
    const original = fs.readFileSync(file, 'utf8');
    for (const line of ['description', '[rules]', '[instructions]', '[skills]', '[skills.descriptions]', '[hooks]', '[mcp]', '[mcp.descriptions]', '[subagents]', '[workflows]', '[launch.env]']) {
      assert.ok(original.includes('# ' + line));
    }
    const args = file === named.path ? ['--env', 'demo'] : [];
    const preview = ['preview', ...args, '--json'];
    const blocks = original.split('\n\n').filter(block => block.includes('\n# '));
    assert.equal(blocks.length, 9);
    for (const block of blocks) {
      fs.writeFileSync(file, original.replace(block, block.replace(/^# /gm, '')));
      ok(...preview);
    }
    assert.equal(JSON.parse(ok('init', ...args, '--porcelain=v1')).status, 'exists');
    assert.equal(fs.readFileSync(file, 'utf8'), original.replace(blocks.at(-1), blocks.at(-1).replace(/^# /gm, '')));
    fs.writeFileSync(file, original.replace(/^# /gm, ''));
  }
  const dotenv = path.join(home, '.env');
  assert.equal(fs.existsSync(dotenv), false);
  const projectSelection = '# Project selection\nACM_ENVS=demo\n';
  fs.writeFileSync(dotenv, projectSelection);
  const current = ok();
  assert.ok(current.includes(path.join(home, '.env')));
  assert.match(current, /env demo\nLocal envs demo\n/);
  assert.match(current, /set ACM_ENVS=NAME in \.env/);
  assert.match(current, next);
  assert.equal(fs.readFileSync(dotenv, 'utf8'), projectSelection);
  const summary = ok('preview');
  assert.match(summary, /^Env +demo, Tools for a focused work session/);
  assert.match(summary, /Rules +AGENTS.demo.md, source demo, configured, native not checked\nInstructions +review-guidance.md/);
  assert.match(summary, /Skills +visible 1, explicit 1, disabled 1 \(self 0, third-party 0, plugin 0, official 0, unknown 3\)/);
  assert.match(summary, /MCP +2/);
  assert.match(summary, /Hooks +2 selected, native required, native registrations not checked/);
  assert.match(summary, /Context +unavailable/);
  assert.match(summary, /Issues +1\n  (?:无法读取 device TOML 文件|agent-key references require the Linux agent-key integration)/);
  assert.doesNotMatch(summary, /ACM_DEMO_TOKEN/);
  assert.match(summary, /unknown +repo-review +visible +Review repository changes for correctness and missing checks\./);
  assert.match(summary, /unknown +release-check +explicit +No description available/);
  assert.equal(ok('preview', '--skills'), summary);
  const expanded = ok('preview', '--skills', '--mcp', '--hooks');
  assert.equal(expanded, summary);
  assert.match(expanded, /^Source +Skill +Mode +Description$/m);
  assert.match(expanded, /^Source +MCP +Mode +Description$/m);
  assert.match(expanded, /^demo +docs_search +enabled +Search the project documentation\.$/m);
  assert.match(expanded, /^Source +Hook +Mode +Description$/m);
  assert.match(expanded, /^demo +launch_review +enabled +No description available$/m);
  assert.deepEqual(JSON.parse(ok('preview', '--json')),
    JSON.parse(ok('preview', '--skills', '--mcp', '--hooks', '--porcelain=v1')));
});
