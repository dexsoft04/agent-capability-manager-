import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { readConfig } from '../core/config.mjs';
import { demo } from './demo.mjs';

const skill = (id, body = 'Synthetic pilot fixture; no tools or model required.') => `---\nname: ${id}\ndescription: Offline discovery marker for ${id}.\n---\n${body}\n`;
export function put(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return file;
}

export function nativeFixture(temp = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-native-fixture-'))) {
  const f = demo(temp), device = f.config;
  const policy = readConfig(f.policyPath, 'policy');
  const home = path.join(temp, 'home');
  const codex = path.join(home, '.codex'), notebookCodex = path.join(home, '.codex-profiles/notebook');
  const pi = path.join(home, '.pi/agent');
  device.native = { mcbeam: { codex: { root: codex, profile: 'microbeam' }, pi: { root: pi } }, notebook: { codex: { root: notebookCodex }, pi: { root: pi } } };
  if (process.env.ACM_PI_ENTRY) device.engines.pi = { executable: process.execPath, nodeEntry: process.env.ACM_PI_ENTRY };
  const work = f.workspaces.mcbeam[0], notebook = f.workspaces.notebook[0];
  put(path.join(work, 'AGENTS.md'), 'NATIVE_PROJECT_MICROBEAM\n');
  put(path.join(notebook, 'AGENTS.md'), 'NATIVE_PROJECT_NOTEBOOK\n');
  put(path.join(work, '.agents/skills/project-native/SKILL.md'), skill('project-native'));
  for (const [id, entry] of Object.entries(policy.registry)) {
    if (id === 'film-index') continue;
    const where = path.join(home, '.agents/skills', id);
    fs.mkdirSync(path.dirname(where), { recursive: true });
    fs.symlinkSync(path.join(device.roots.assets, entry.source.path), where, 'dir');
  }
  // Pi uses its own fixture HOME below when comparing additive skills; the same desired IDs are already native to Codex.
  const piHome = path.join(temp, 'pi-home');
  const disabled = put(path.join(home, '.agents/skills/native-codex-disabled/SKILL.md'), skill('native-codex-disabled'));
  put(path.join(home, '.agents/skills/native-codex-keep/SKILL.md'), skill('native-codex-keep'));
  for (const [root, id] of [[codex, 'DEVOPS'], [notebookCodex, 'NOTEBOOK']]) {
    put(path.join(root, 'AGENTS.md'), `NATIVE_CODEX_${id}\n`);
    put(path.join(root, 'config.toml'), `approval_policy = "on-request"\nsandbox_mode = "workspace-write"\n[features]\nhooks = true\n[[skills.config]]\npath = ${JSON.stringify(disabled)}\nenabled = false\n`);
    put(path.join(root, 'hooks.json'), '{"hooks":{}}\n');
  }
  put(path.join(codex, 'microbeam.config.toml'), 'model_reasoning_effort = "low"\n');
  const codexExplicit = (id) => put(path.join(home, '.agents/skills', id, 'agents/openai.yaml'), 'policy:\n  allow_implicit_invocation: false\n');
  // These aliases point only inside this isolated, disposable fixture.
  codexExplicit('gameplay-e2e-testing');
  codexExplicit('notebook-review');
  const disabledPi = put(path.join(pi, 'skills/native-pi-disabled/SKILL.md'), skill('native-pi-disabled'));
  put(path.join(piHome, '.agents/skills/pi-global/SKILL.md'), skill('pi-global'));
  put(path.join(pi, 'skills/native-pi-keep/SKILL.md'), skill('native-pi-keep'));
  put(path.join(pi, 'skills/native-pi-explicit/SKILL.md'), skill('native-pi-explicit').replace('---\nSynthetic', 'disable-model-invocation: true\n---\nSynthetic'));
  put(path.join(pi, 'AGENTS.md'), 'NATIVE_PI_CONTEXT\n');
  put(path.join(pi, 'APPEND_SYSTEM.md'), 'NATIVE_PI_APPEND\n');
  put(path.join(pi, 'settings.json'), JSON.stringify({ skills: [`-${disabledPi}`], extensions: ['-builtin:mcp'], defaultProjectTrust: 'always' }));
  policy.projects.mcbeam['gameplay-e2e-testing'] = 'disabled';
  policy.roleSkills = { developer: { 'gameplay-e2e-testing': 'disabled' } };
  policy.workspaceSkills = { 'mcbeam-main': { 'gameplay-e2e-testing': 'explicit' } };
  fs.writeFileSync(f.policyPath, JSON.stringify(policy));
  fs.writeFileSync(f.devicePath, JSON.stringify(device));
  const ambient = (engine) => ({ HOME: engine === 'pi' ? piHome : home, PATH: process.env.PATH, TMPDIR: temp, XDG_CONFIG_HOME: path.join(temp, 'xdg-config'),
    XDG_DATA_HOME: path.join(temp, 'xdg-data'), XDG_CACHE_HOME: path.join(temp, 'xdg-cache'), XDG_STATE_HOME: path.join(temp, 'xdg-state'),
    PI_OFFLINE: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });
  const context = (engine, role = 'reviewer', project = 'mcbeam') => ({ engine, role, project, bot: 'terminal', workspace: f.workspaces[project][0] });
  return { ...f, temp, home, piHome, codex, notebookCodex, pi, work, notebook, policy, device, ambient, context };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const f = nativeFixture();
  console.log(JSON.stringify({ root: f.temp, policy: f.policyPath, device: f.devicePath, home: f.home, piHome: f.piHome,
    microbeam: f.work, notebook: f.notebook }, null, 2));
}