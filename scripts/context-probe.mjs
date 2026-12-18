import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { probeVersion } from '../core/adapters.mjs';
import { nativeLaunchArgs } from '../core/native.mjs';
import { readUserConfig } from '../core/config.mjs';
import { hash, normalizedInstruction, prepare } from '../core/plan.mjs';
import { SessionStore } from '../core/store.mjs';
import { nativeFixture, put } from './native-fixture.mjs';

// Isolated reconstruction of the 759d36e named-guidance path vs ordinary ACM Codex.
// Debug renderer only, no turn and no network. Never print rendered input or tool schema contents.
const f = nativeFixture();
const store = new SessionStore(f.temp);
const oldFile = path.join(f.codex, 'baseline.config.toml');
const zigo = path.join(f.root, 'zigo2048');
put(path.join(zigo, 'AGENTS.md'), 'NATIVE_PROJECT_ZIGO\n');
const cwdByProject = { mcbeam: f.work, zigo2048: zigo };
const input = 'ACM_AB_MARKER';
const socketDenial = 'connect,sendto,sendmsg,sendmmsg,io_uring_setup';
const bytes = (text) => Buffer.byteLength(text);
const visible = (rows) => rows.flatMap((row) => row.content?.flatMap((x) => typeof x.text === 'string' ? [{ role: row.role, text: x.text }] : []) ?? []);
const size = (rows) => Object.fromEntries(['developer','user','system','assistant'].map((role) => [role, rows.filter((row) => row.role === role).reduce((n, row) => n + bytes(row.text), 0)]));
const compare = (before, after) => ({ before, after, delta: after - before, percent: before ? +((after - before) * 100 / before).toFixed(2) : null });
try {
  assert.ok(!fs.readdirSync(f.codex).some((n) => n.endsWith('.config.toml')));
  const ambient = f.ambient('codex');
  const spec = probeVersion(f.device, 'codex', { ambient, temp: f.temp });
  assert.ok(spec.compatible);
  const config = path.join(f.codex, 'config.toml');
  const schemaFixture = process.env.ACM_AB_WITH_SCHEMA === '1';
  const model = 'gpt-5.6-sol';
  const base = fs.readFileSync(config, 'utf8').replace('[features]\n', schemaFixture ? '[features]\ncode_mode = true\n' : '[features]\n');
  put(config, `model = ${JSON.stringify(model)}\nmodel_reasoning_effort = "medium"\n${base}`);
  fs.appendFileSync(config, '\n[memories]\ngenerate_memories = false\nuse_memories = false\n');
  const env = { ...ambient, DISABLE_TELEMETRY: '1' };
  const render = (cwd, args) => {
    const r = spawnSync('/usr/bin/timeout', ['--kill-after=1s', '8s', '/usr/bin/strace', '-qq', '-f', '-o', '/dev/null', '-e', `inject=${socketDenial}:error=EPERM`,
      spec.file, ...spec.prefix, ...args, 'debug', 'prompt-input', input], { cwd, env, encoding: 'utf8', timeout: 10000, maxBuffer: 4 * 1024 * 1024 });
    assert.equal(r.status, 0, 'isolated renderer failed');
    try { return JSON.parse(r.stdout); } catch { throw new Error('isolated renderer did not return JSON'); }
  };
  const migration = readUserConfig(fileURLToPath(new URL('../policies/codex-platform-migration.toml', import.meta.url)), 'policy');
  const roots = { ...f.device.roots };
  // Use the real role/project selections with synthetic, same-ID skill metadata, not private skill bodies.
  fs.unlinkSync(path.join(f.home, '.agents/skills/gameplay-e2e-testing/agents/openai.yaml'));
  roots['gameplay-skill'] = path.join(roots.assets, 'Skills/personal');
  for (const [id, { source, description }] of Object.entries(migration.registry)) {
    if (id === 'gameplay-e2e-testing') continue;
    const parent = path.join(f.temp, source.root);
    put(path.join(parent, id, 'SKILL.md'), `---\nname: ${id}\ndescription: ${description}\n---\nSynthetic skill body.\n`);
    fs.symlinkSync(path.join(parent, id), path.join(f.home, '.agents/skills', id), 'dir');
    roots[source.root] = parent;
  }
  const dir = process.argv[2]; // Optional: operator-approved local staged Markdown; never stdout.
  for (const [project, cwd] of Object.entries(cwdByProject)) {
    const sourceText = dir ? fs.readFileSync(path.join(dir, `${project}.md`)) : Buffer.from('SYNTHETIC_PLATFORM_GUIDANCE: use reviewed local assets when needed.');
    const text = normalizedInstruction(sourceText);
    const id = `${project}-platform`;
    const source = { root: 'assets', path: `paired-${project}.md`, kind: 'personal' };
    put(path.join(f.device.roots.assets, source.path), text);
    const policy = { ...migration, instructions: { [id]: { source, when: { project }, requiresNative: true } } };
    const device = { ...f.device, native: {}, roots, instructionApprovals: { [id]: hash(text) }, workspaces: { mcbeam: [f.work], zigo2048: [zigo] } };
    for (const role of ['developer', 'reviewer']) {
      const selection = { project, bot: 'terminal', engine: 'codex', role, workspace: cwd };
      const plan = prepare(policy, device, selection, { ambient });
      assert.deepEqual(plan.view.issues, []);
      const session = store.apply(plan);
      const newArgs = nativeLaunchArgs(session.directory, plan).slice(1);
      const oldArgs = newArgs.slice(0, -2);
      assert.match(newArgs.at(-1), /^developer_instructions=/);
      const newRows = render(cwd, newArgs);
      put(oldFile, `developer_instructions=${JSON.stringify(text)}\n`);
      let oldRows;
      try { oldRows = render(cwd, ['-p', 'baseline', ...oldArgs]); } finally { fs.unlinkSync(oldFile); store.rollback(session.id); }
      const a = visible(oldRows), b = visible(newRows);
      assert.ok(a.some((x) => x.text.includes(text)) && b.some((x) => x.text.includes(text)), 'canonical fragment lost in render');
      const aRest = a.filter((x) => !x.text.includes(text));
      const bRest = b.filter((x) => !x.text.includes(text));
      assert.deepEqual(aRest, bRest, 'visible input outside managed guidance changed');
      const list = (rows) => rows.filter((row) => row.type === 'additional_tools').flatMap((row) => row.tools);
      const toolsBefore = list(oldRows), toolsAfter = list(newRows);
      if (schemaFixture) assert.ok(toolsBefore.length > 0, 'the renderer did not expose the expected built-in schema');
      assert.equal(JSON.stringify(toolsBefore) === JSON.stringify(toolsAfter), true, 'observable tool schema changed');
      const counts = (rows) => rows.reduce((n, { text }) => n + (text.match(/^\S*\s*-\s+[a-z0-9-]+: .*\(file:\s/gm) ?? []).length, 0);
      assert.equal(counts(aRest), counts(bRest));
      assert.equal(aRest.some(({ text }) => /^- backend-plan-reviewer:/m.test(text)), role === 'reviewer', 'review skill must match role');
      const nativeAgents = (rows) => rows.filter(({ text }) => /NATIVE_(?:CODEX_USER|PROJECT_)/.test(text)).reduce((n, row) => n + bytes(row.text), 0);
      console.log(JSON.stringify({ project, role, input: dir ? 'local-guidance-isolated' : 'synthetic-guidance', engine: spec.version, model, reasoning: 'medium',
        entry: 'terminal-debug-renderer', memory: 'fixture-empty-generation-and-use-off', prompt: 'same-short-new-session', schemaFixture,
        visibleMessageUtf8Bytes: compare(a.reduce((n, x) => n + bytes(x.text), 0), b.reduce((n, x) => n + bytes(x.text), 0)),
        developerMessageUtf8Bytes: compare(size(a).developer, size(b).developer), agentsContainingMessageUtf8Bytes: compare(nativeAgents(a), nativeAgents(b)),
        skillsIndexMarkers: counts(aRest), observableToolSchemas: toolsBefore.length,
        observableToolSchemaUtf8Bytes: toolsBefore.length ? compare(bytes(JSON.stringify(toolsBefore)), bytes(JSON.stringify(toolsAfter))) : null,
        mcp: 'no real MCP or remote tools; final wire tools not queried', actualInputTokens: null }));
    }
  }
} finally { fs.rmSync(f.temp, { recursive: true, force: true }); }
