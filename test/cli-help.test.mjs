import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { previewContext, previewTable } from '../core/cli-preview.mjs';
import { assemblySize } from '../core/assembly-size.mjs';
import { readSkillAuthor } from '../core/skill-summary.mjs';
import { textWidth } from '../core/terminal-text.mjs';

const cli = process.env.ACM_HELP_TEST_ENTRY ?? fileURLToPath(new URL('../bin/acm.mjs', import.meta.url));

test('context preview partitions the existing estimate without changing its JSON fields', () => {
  const active = (origin, indexBytes) => ({ status: 'native-skill-matched', mode: 'visible', origin, indexBytes });
  const estimate = assemblySize([active('self', 42), active('official', 1_011), active('plugin', 2_222)],
    [], [{ bytes: 2_333 }], { inventoriesNativeSkills: true });
  const show = (size, nativeInspection, columns = 80) => previewContext(size, { nativeInspection, columns,
    safe: value => value }).join('\n');
  assert.equal(JSON.parse(JSON.stringify(estimate)).contextBytes, 5_608);
  assert.deepEqual(Object.keys(estimate), ['skills', 'contextBytes', 'skillIndexBytes', 'instructionBytes']);
  assert.match(show(estimate, true), /ACM Managed +2,375 B\nNative Skills +1,011 B\nPlugin Skills +2,222 B\nTotal +5,608 B/);
  assert.match(show(estimate, true, 100), /Skill index counts name, newline and description\. First model requests may differ\./);
  const empty = assemblySize([], [], [{ bytes: 1_000 }], { inventoriesNativeSkills: true });
  assert.match(show(empty, true), /Native Skills +0 B counted\nPlugin Skills +0 B counted/);
  assert.match(show(assemblySize([], [], [{ bytes: 1_000 }]), true), /Native Skills +Not counted\nPlugin Skills +Not counted/);
  assert.match(show({ contextBytes: 1_000 }, false), /ACM Managed +1,000 B\nNative Skills +Not probed/);
  assert.ok(show(estimate, true, 24).split('\n').every(line => textWidth(line) <= 24));
});

test('preview columns wrap wide text and long IDs without dropping content', () => {
  const id = 'very-long-skill-id-for-an-installation-with-many-subsystem-workflows';
  const mixed = '用工具检查多语言项目的配置和上下文是否一致，并保留字段值。 Review findings and verify configuration.';
  const author = 'An independent group with a long author attribution';
  const rows = [[author, id, 'Manual', mixed], ['-', 'plain', 'Auto', 'English description.']];
  for (const width of [80, 120]) {
    const [header, ...lines] = previewTable('Skill', rows, width);
    assert.match(header, /^Author +Skill +Trigger +Description$/);
    assert.ok(lines.every(line => textWidth(line) <= width));
    const skillStart = header.indexOf('Skill');
    const modeStart = header.indexOf('Trigger');
    const start = header.indexOf('Description');
    const first = lines.slice(0, -1);
    assert.equal(first.map(line => line.slice(skillStart, modeStart).trim()).join(''), id);
    assert.equal(first.map(line => line.slice(0, skillStart).replaceAll(' ', '')).join(''), author.replaceAll(' ', ''));
    assert.equal(first.map(line => line.slice(start).replaceAll(' ', '')).join(''), mixed.replaceAll(' ', ''));
    assert.equal(lines.at(-1).slice(start), 'English description.');
    assert.doesNotMatch(lines.join('\n'), /\n[-─]+\n|\|/);
  }
  const narrow = previewTable('Skill', rows, 32);
  assert.ok(narrow.every(line => textWidth(line) <= 32));
  assert.match(narrow.join('\n'), /Description +English\n +description\./);
});

test('Skill authorship uses explicit local attribution and omits contacts, ambiguities and publisher names', t => {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'acm-skill-author-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'SKILL.md');
  const put = value => fs.writeFileSync(file, `---\nname: example\ndescription: Example\n${value}---\n`);
  const manifest = value => fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify(value));
  const author = () => readSkillAuthor(file, 'example');
  put('metadata:\n  author: 研发生态工具团队\n');
  assert.equal(author(), '研发生态工具团队');
  put('author: Team Example <maintainer@example.org>\n');
  assert.equal(author(), 'Team Example');
  put('metadata:\n  contributors:\n    author: Unrelated\n');
  assert.equal(author(), undefined);
  put('author: "Example \\u001b[31m"\n');
  assert.equal(author(), undefined);
  put('author: 作者@example.org\n');
  assert.equal(author(), undefined);
  put('author: Team Example\nmetadata:\n  author: Different Team\n');
  assert.equal(author(), undefined);
  put('author: Team Example\nauthor: Team Example\n');
  assert.equal(author(), undefined);
  put('');
  manifest({ name: 'different-package', author: 'Unrelated', repository: 'https://github.com/org/repo' });
  assert.equal(author(), undefined);
  manifest({ name: 'example', publisher: 'Unrelated', repository: 'https://github.com/org/repo' });
  assert.equal(author(), undefined);
  manifest({ name: '@fixture/example', author: { name: 'Package Team', email: 'maintainer@example.org' } });
  assert.equal(author(), 'Package Team');
  put('author: Different Team\n');
  assert.equal(author(), undefined);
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
  assert.match(quickStart, /Start Codex, Pi, or Claude/);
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
  assert.match(previewHelp.usage[0], /\[ENGINE \| --engine ENGINE \| --entry PROGRAM\]/);
  assert.ok(previewHelp.examples.includes('acm preview --env demo codex'));
  assert.ok(previewHelp.examples.includes('acm preview --env demo codex --verbose'));
  assert.match(invoke('preview', '--help').stdout, /ENGINE +Select codex, pi, or claude/);
  assert.doesNotMatch(JSON.stringify(root), /--allow-limited|\bdsh\b/);
  assert.doesNotMatch(invoke('run', '--help').stdout, /--allow-limited|\bdsh\b/);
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
  assert.match(invoke('preview').stdout, /^Engine +Unspecified$/m);
  for (const engine of ['codex', 'pi', 'claude']) {
    const legacy = readJson(['preview', '--engine', engine, '--json']);
    assert.deepEqual(readJson(['preview', engine, '--porcelain=v1']), legacy);
    assert.deepEqual(readJson(['preview', '--json', engine]), legacy);
    assert.match(invoke('preview', '--engine', engine).stdout, /^Env +common/m);
    assert.equal(invoke('preview', engine).stdout, invoke('preview', '--engine', engine).stdout);
    assert.match(invoke('preview', engine).stdout, new RegExp(`^Engine +${engine} \\(not probed\\)$`, 'm'));
  }
  const previewErrors = [
    [['codex', 'pi'], /one engine/],
    [['codex', '--engine', 'codex'], /one engine/],
    [['--engine', 'codex', 'codex'], /one engine/],
    [['--engine', 'codex', '--engine', 'pi'], /one engine/],
    [['codex', '--entry', 'codex-notebook'], /mutually exclusive/],
    [['--entry', 'codex-notebook', 'codex'], /mutually exclusive/],
    [['--engine', 'codex', '--entry', 'codex-notebook'], /mutually exclusive/],
    [['--entry', 'codex-notebook', '--entry', 'codex-dev'], /only one --entry/],
    [['unsupported'], /Unknown preview engine "unsupported"/],
    [['--engine', 'unsupported'], /Unknown preview engine "unsupported"/],
    [['--', 'codex'], /require ENGINE or --entry PROGRAM/],
  ];
  for (const [args, pattern] of previewErrors) {
    const result = invoke('preview', '--json', ...args);
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, '');
    const diagnostic = JSON.parse(result.stderr).error;
    assert.equal(diagnostic.code, 'USAGE');
    assert.match(diagnostic.message, pattern);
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
  assert.match(summary, /^Env +demo\nDescription +Tools for a focused work session/);
  assert.doesNotMatch(summary, /^Type +Source +Scope +Path$/m);
  assert.match(summary, /Skills +Auto 1 +Manual 1 +Disabled 1\nOwners +Self 0 +Other 0 +Plugin 0 +Official 0 +Unknown 3/);
  assert.match(summary, /MCP +Selected 2/);
  assert.match(summary, /Hooks +Selected 2 +Managed 0\nNative Hooks +Required\nRegistrations +Not probed/);
  assert.match(summary, /Context \(estimate\)\nACM Managed +Not estimated\nNative Skills +Not probed\nPlugin Skills +Not probed\nTotal +Not estimated/);
  assert.match(summary, /Issues +3\n  (?:无法读取 device TOML 文件|agent-key references require the Linux agent-key integration)/);
  assert.match(summary, /Rules \(ACM demo\) +No device source +AGENTS.demo.md/);
  assert.match(summary, /Instructions \(ACM demo\) +No device source +review-guidance.md/);
  assert.doesNotMatch(summary, /ACM_DEMO_TOKEN/);
  assert.match(summary, /- +repo-review +Auto +Review repository changes for correctness and missing checks\./);
  assert.match(summary, /- +release-check +Manual +No description available/);
  assert.match(summary, /- +media-index +- +No description available/);
  assert.equal(ok('preview', '--skills'), summary);
  const expanded = ok('preview', '--skills', '--mcp', '--hooks');
  assert.equal(expanded, summary);
  assert.match(expanded, /^Author +Skill +Trigger +Description$/m);
  assert.match(expanded, /^Source +MCP +Mode +Description$/m);
  assert.match(expanded, /^demo +docs_search +enabled +Search the project documentation\.$/m);
  assert.match(expanded, /^Source +Hook +Mode +Description$/m);
  assert.match(expanded, /^demo +launch_review +enabled +No description available$/m);
  assert.deepEqual(JSON.parse(ok('preview', '--json')),
    JSON.parse(ok('preview', '--skills', '--mcp', '--hooks', '--porcelain=v1')));
});
