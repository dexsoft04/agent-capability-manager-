import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { codexBundled, engineArgs, engineEnvironment, probeVersion } from '../core/adapters.mjs';
import { readConfig } from '../core/config.mjs';
import { prepare } from '../core/plan.mjs';
import { SessionStore } from '../core/store.mjs';
import { demo } from './demo.mjs';

function command(file, args, options) {
  const p = spawnSync(file, args, { ...options, encoding: 'utf8', timeout: 5000, maxBuffer: 512 * 1024, windowsHide: true });
  assert.equal(p.status, 0, `offline command failed (${p.error?.code ?? p.status})`);
  return p.stdout;
}
function jsonLines(spec, args, options, input, select) {
  return new Promise((resolve, reject) => {
    const proc = spawn(spec.file, [...spec.prefix, ...args], { ...options, stdio: ['pipe', 'pipe', 'ignore'] });
    let answer;
    const timer = setTimeout(() => proc.kill('SIGKILL'), 5500);
    const lines = createInterface({ input: proc.stdout });
    lines.on('line', (line) => {
      try {
        const chosen = select(JSON.parse(line));
        if (chosen !== undefined) { answer = chosen; proc.stdin.end(); }
      } catch { /* Ignore non-protocol diagnostics. */ }
    });
    proc.stdin.on('error', () => {});
    proc.on('error', reject);
    proc.on('close', () => {
      clearTimeout(timer);
      if (answer !== undefined) resolve(answer); else reject(new Error('offline protocol did not return the expected reply'));
    });
    proc.stdin.write(input.map((v) => JSON.stringify(v)).join('\n') + '\n');
  });
}
const repoSkill = (cwd) => {
  const local = path.join(cwd, '.agents/skills/unmanaged-fixture');
  fs.mkdirSync(local, { recursive: true });
  fs.writeFileSync(path.join(local, 'SKILL.md'), '---\nname: unmanaged-fixture\ndescription: Synthetic discovery marker.\n---\n\nMarker only.\n');
  return path.join(cwd, '.agents');
};
const managed = ['gameplay-e2e-testing', 'repo-practices'];
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-offline-suite-'));
const store = new SessionStore(root);
let passed = 0, failed = 0;
try {
  const fixture = demo(root);
  const home = path.join(root, 'test-home');
  fs.mkdirSync(home);
  const device = fixture.config;
  const ambient = { PATH: process.env.PATH, HOME: home, USERPROFILE: home };
  if (process.env.ACM_PI_ENTRY) device.engines.pi = { executable: process.execPath, nodeEntry: process.env.ACM_PI_ENTRY };
  const policy = readConfig(fixture.policyPath, 'policy');
  const cwd = fixture.workspaces.mcbeam[0];
  for (const engine of ['codex', 'pi', 'claude', 'dsh']) {
    let session;
    try {
      const spec = probeVersion(device, engine, { ambient, temp: root });
      assert.equal(spec.compatible, true, 'engine version has no verified contract');
      const context = { project: 'mcbeam', bot: 'terminal', engine, role: 'reviewer', workspace: cwd };
      const plan = prepare(policy, device, context, { home, ambient });
      session = store.apply(plan);
      const env = engineEnvironment(session.directory, engine, { ambient });
      const options = { cwd, env };
      const args = engineArgs(session.directory, engine, plan.view.items);
      let evidence;
      if (engine === 'codex') {
        const listSkills = (runOptions = options) => jsonLines(spec, [...args, 'app-server'], runOptions, [
          { id: 1, method: 'initialize', params: { clientInfo: { name: 'acm-offline', version: '0.1.0' } } },
          { method: 'initialized' }, { id: 2, method: 'skills/list', params: { cwds: [cwd], forceReload: true } },
        ], (msg) => msg.id === 2 && msg.result ? msg.result.data[0] : undefined);
        const basePolicy = structuredClone(policy);
        basePolicy.defaults = {}; basePolicy.projects.mcbeam = {};
        const baseline = store.apply(prepare(basePolicy, device, context, { home, ambient }));
        let native;
        try {
          const pristine = await listSkills({ cwd, env: engineEnvironment(baseline.directory, engine, { ambient }) });
          assert.deepEqual(pristine.errors, []);
          native = pristine.skills.map((s) => `${s.scope}:${s.name}`).sort();
          assert.deepEqual(native, codexBundled.map((name) => `system:${name}`));
        } finally { store.rollback(baseline.id); }
        let result = await listSkills();
        assert.deepEqual(result.errors, []);
        const ownSkills = result.skills.filter((s) => s.path.startsWith(path.join(env.HOME, '.agents/skills')));
        assert.deepEqual(ownSkills.map((s) => s.name).sort(), managed);
        assert.deepEqual(result.skills.filter((s) => !ownSkills.includes(s)).map((s) => `${s.scope}:${s.name}`).sort(), native);
        const unmanaged = repoSkill(cwd);
        try {
          result = await listSkills();
          assert.ok(result.skills.some((s) => s.name === 'unmanaged-fixture' && s.scope === 'repo'));
          assert.ok(prepare(policy, device, context, { home, ambient }).view.issues.length);
        } finally { fs.rmSync(unmanaged, { recursive: true }); }
        evidence = ['native skills/list: exactly 2 managed skills', `stock native names unchanged by ACM: ${native.join(', ') || '(none exposed by this build)'}`,
          'negative control: project skill is discoverable without ACM; ACM blocked it', 'AGENTS.md native target assembled; runtime injection not queried'];
      } else if (engine === 'pi') {
        const unmanaged = repoSkill(cwd);
        try {
          const reply = await jsonLines(spec, [...args, '--mode', 'rpc'], options, [{ id: 'commands', type: 'get_commands' }],
            (msg) => msg.id === 'commands' && msg.success ? msg.data.commands : undefined);
          const skills = reply.filter((x) => x.source === 'skill').map((x) => x.name).sort();
          assert.deepEqual(skills, managed.map((s) => `skill:${s}`));
          assert.ok(prepare(policy, device, context, { home, ambient }).view.issues.length);
          evidence = ['real RPC get_commands: both managed skills, no unmanaged project skill; explicit skill still human-invocable',
            'ACM refuses a managed launch in the negative-control project to avoid hiding its preexisting skills'];
          if (process.env.ACM_PI_SDK) {
            fs.writeFileSync(path.join(cwd, 'AGENTS.md'), 'native-project-fixture\n');
            try {
              const fromSdk = command(process.execPath, ['--input-type=module', '-e', `
                const sdk = await import(process.argv[1]);
                const loader = new sdk.DefaultResourceLoader({cwd: process.cwd(), agentDir: process.env.PI_CODING_AGENT_DIR,
                  noSkills:true, noExtensions:true, noPromptTemplates:true, noThemes:true,
                  additionalSkillPaths: JSON.parse(process.argv[2])});
                await loader.reload();
                const {skills}=loader.getSkills();
                const {agentsFiles}=loader.getAgentsFiles();
                console.log(JSON.stringify({skills:skills.map(s=>[s.name,s.disableModelInvocation ?? false]), native:agentsFiles.map(x=>x.path)}));`,
              pathToFileURL(process.env.ACM_PI_SDK).href, JSON.stringify(managed.map((s) => path.join(session.directory, 'bundle/skills', s)))], options);
              const observed = JSON.parse(fromSdk);
              assert.deepEqual(observed.skills.sort(), [['gameplay-e2e-testing', true], ['repo-practices', false]]);
              assert.deepEqual(observed.native, [path.join(env.PI_CODING_AGENT_DIR, 'AGENTS.md'), path.join(cwd, 'AGENTS.md')]);
              evidence.push('SDK resource loader: explicit flag true; isolated role AGENTS.md followed by native project AGENTS.md');
            } finally { fs.rmSync(path.join(cwd, 'AGENTS.md')); }
          }
        } finally { fs.rmSync(unmanaged, { recursive: true }); }
      } else if (engine === 'claude') {
        const help = command(spec.file, [...spec.prefix, ...args, '--help'], options);
        assert.match(help, /--bare/); assert.match(help, /--setting-sources/);
        assert.equal(plan.view.instructions.activation, 'preview-only');
        evidence = ['native version and managed flags accepted for --help only', 'skill directory/model visibility not runtime-verified; no native instruction injection'];
      } else {
        const config = command(spec.file, [...spec.prefix, ...args, '--dump-config'], options);
        assert.match(config, /id: upstream-skills\n[^\n]*\n\s+disabled: true/);
        assert.match(config, /id: skill-filesystem\n[^\n]*\n\s+config:\n\s+includeDefaultRoots: false/);
        assert.match(config, /id: agent-instructions/);
        const dist = path.resolve(path.dirname(spec.file), '../node_modules/@deepseek-ai/dsh-skill-filesystem/lib/index.js');
        const unmanaged = repoSkill(cwd);
        try {
          const details = command(process.execPath, ['--input-type=module', '-e', `
            const { FileSystemSkillProvider } = await import(process.argv[1]);
            const ctx={inject(){}, get(){}, logger(){return {warn(){},debug(){}};}};
            const p=new FileSystemSkillProvider(ctx,{invalidate(){},signal:new AbortController().signal},
              {includeDefaultRoots:false,watch:false,customSkillDirs:[process.env.DSH_HOME+'/skills']});
            try {const r=await p.list({cwd:process.cwd()});
              console.log(JSON.stringify((r.candidates??r).map(x=>[x.name,x.invocation.modelInvocable,x.invocation.userInvocable])));
            } finally {await p.dispose();}`, pathToFileURL(dist).href], options);
          assert.deepEqual(JSON.parse(details).sort(), [['gameplay-e2e-testing', false, true], ['repo-practices', true, true]]);
        } finally { fs.rmSync(unmanaged, { recursive: true }); }
        evidence = ['headless launcher --dump-config: isolated filesystem provider, upstream provider disabled', 'installed filesystem provider: exact names, explicit-only user visibility, unmanaged project omitted', 'native AGENTS.md target and profile row present, no model'];
      }
      store.rollback(session.id);
      session = undefined;
      console.log(JSON.stringify({ engine, version: spec.version, evidence }));
      passed++;
    } catch (error) {
      // No child env, raw stdout, or child stderr in evidence. Details here are synthetic assertion failures only.
      console.error(JSON.stringify({ engine, failure: error.message.slice(0, 700) }));
      failed++;
    } finally { if (session) { try { store.rollback(session.id); } catch { /* Outer temp cleanup. */ } } }
  }
} finally { fs.rmSync(root, { recursive: true, force: true }); }
console.log(JSON.stringify({ passed, failed, liveModelCalls: 0 }));
process.exitCode = failed ? 1 : 0;