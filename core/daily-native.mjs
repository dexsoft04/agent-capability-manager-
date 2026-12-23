import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { probeVersion } from './adapters.mjs';
import { AcmError, requireThat, resolveSelection } from './config.mjs';
import { checkPiSkillAddition } from './native.mjs';
import { assemblyAssets, hash, normalizedInstruction, requireExecutableOutsideWorkspace } from './plan.mjs';
import { processExit } from './run.mjs';

const nativeEngines = {
  pi: {
    version: '1.11.0',
    commands: ['install', 'remove', 'uninstall', 'update', 'list', 'config', 'auth', 'mcp'],
    redirects: /^(?:--agent-dir|--no-skills|-ns|--no-extensions|-ne|--export|--list-models)(?:=|$)/,
  },
  claude: {
    version: '2.1.356',
    commands: ['accept-program', 'agents', 'attach', 'auth', 'auto-mode', 'doctor', 'gateway', 'import', 'install',
      'logs', 'mcp', 'plugin', 'plugins', 'purge', 'respawn', 'rm', 'setup-token', 'stop', 'kill', 'ultrareview', 'update', 'upgrade'],
    redirects: /^(?:--bare|--safe-mode|--restricted|--bg|--remote|--remote-control|--teleport|--continue|-c|--resume|-r|--fork-session|--worktree|-w|--tmux|--plugin-url|--plugin-dir|--disable-slash-commands)(?:=|$)/,
  },
};

const present = file => fs.lstatSync(file, { throwIfNoEntry: false });
function real(file) {
  try { return fs.realpathSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
}

function nativeRoot(engine, ambient) {
  const home = ambient.HOME || os.homedir();
  const root = engine === 'pi' ? ambient.PI_CODING_AGENT_DIR || path.join(home, '.pi/agent') :
    ambient.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  return { home, root: path.resolve(root) };
}

function skillMetadata(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    requireThat(stat.isFile() && stat.size <= 1024 * 1024, 'Skill must be a bounded regular file.', 'SKILL_METADATA');
    const buffer = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = fs.readSync(fd, buffer, length, buffer.length - length);
      if (!read) break;
      length += read;
    }
    requireThat(length === stat.size, 'Skill changed during inspection.', 'SKILL_METADATA');
    const content = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length)).replaceAll('\r\n', '\n');
    const frontmatter = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(content);
    const header = frontmatter?.[1] ?? '';
    const scalar = key => {
      const rows = header.match(new RegExp(`^(?:${key}|"${key}"|'${key}')[ \\t]*:.*$`, 'gm')) ?? [];
      requireThat(rows.length <= 1, 'Skill frontmatter has a duplicate field.', 'SKILL_METADATA');
      return rows[0]?.slice(rows[0].indexOf(':') + 1).trim();
    };
    requireThat(!/^\s*(?:<<[ \t]*:|\? )/m.test(header), 'Complex Skill frontmatter requires native verification.', 'SKILL_METADATA');
    const flag = key => {
      const value = scalar(key);
      requireThat(value === undefined || /^(?:true|false)(?:[ \t]+#.*)?$/.test(value), 'Skill invocation metadata is ambiguous.', 'SKILL_METADATA');
      return value?.startsWith('true');
    };
    const name = /^(?:"([a-z0-9-]+)"|'([a-z0-9-]+)'|([a-z0-9-]+))(?:[ \t]+#.*)?$/.exec(scalar('name') ?? '');
    requireThat(name && !/^(?:["']{2}|null|~)?$/.test(scalar('description') ?? ''), 'Skill must declare a name and description.', 'SKILL_METADATA');
    const plain = new Set(['name', 'description', 'license', 'compatibility', 'metadata',
      'disable-model-invocation', 'user-invocable', 'argument-hint']);
    const claudeAdditive = header.split('\n').filter(line => /^[^# \t]/.test(line)).every(line => {
      const key = /^(?:"([\w-]+)"|'([\w-]+)'|([\w-]+))[ \t]*:/.exec(line);
      return key && plain.has(key[1] ?? key[2] ?? key[3]);
    }) && !/!\`/.test(content.slice(frontmatter?.[0].length));
    return { name: name[1] ?? name[2] ?? name[3], explicit: flag('disable-model-invocation'),
      userInvocable: flag('user-invocable'), claudeAdditive };
  } finally { fs.closeSync(fd); }
}

function skillEntries(engine, root, home, cwd, id) {
  const dirs = engine === 'pi' ? [path.join(root, 'skills'), path.join(home, '.agents/skills')] : [path.join(root, 'skills')];
  for (let dir = cwd; dir !== path.dirname(dir); dir = path.dirname(dir)) {
    dirs.push(...(engine === 'pi' ? [path.join(dir, '.pi/skills'), path.join(dir, '.agents/skills')] : [path.join(dir, '.claude/skills')]));
  }
  return [...new Set(dirs.flatMap(dir => [path.join(dir, id, 'SKILL.md'),
    ...(engine === 'pi' ? [path.join(dir, `${id}.md`)] : [])]))].filter(present);
}

function selectedSkill(engine, root, home, cwd, locateSkill, { id, mode }) {
  const row = { id, mode };
  const entries = skillEntries(engine, root, home, cwd, id);
  if (mode === 'disabled') {
    // Neither CLI has a per-Skill session switch that preserves native discovery and permissions.
    return { ...row, status: 'unsupported', reason: 'No native per-Skill session disable.', standardPaths: entries.length };
  }
  const asset = locateSkill(id, () => {});
  requireThat(asset, 'Skill is missing from the configured libraries.', 'ASSEMBLY_REFERENCE');
  const { name, explicit, userInvocable, claudeAdditive } = skillMetadata(asset.file);
  requireThat(name === id, 'Skill name differs from its ACM ID.', 'SKILL_METADATA');
  requireThat(Boolean(explicit) === (mode === 'explicit') && (engine === 'pi' || userInvocable !== false),
    'Native invocation metadata differs from the ACM request.', 'SKILL_METADATA');
  if (entries.length) {
    if (entries.some(file => real(file) !== asset.file)) {
      return { ...row, status: 'unverified', reason: 'A standard native path points to a different Skill.', standardPaths: entries.length };
    }
    return { ...row, status: 'native-candidate', standardPaths: entries.length };
  }
  if (engine === 'pi') checkPiSkillAddition(root, home, cwd, id);
  else requireThat(claudeAdditive, 'New Claude Skills with unverified frontmatter or command expansion stay in the library.', 'SKILL_METADATA');
  return { ...row, status: 'session-addition', command: engine === 'pi' ? `/skill:${id}` : `/acm-session:${id}`, source: asset.file };
}

function checkGuide(readReference, kind, file) {
  const ref = readReference(kind, file);
  const digest = hash(ref.body);
  normalizedInstruction(Buffer.from(ref.body), kind === 'rules' ? 32768 : 8192);
  requireThat(kind === 'rules' || digest === ref.approval,
    'The current instruction content has no device approval.', 'ASSEMBLY_REFERENCE');
  return ref;
}

const outcome = (fn, keys) => {
  try { return { ...keys, ...fn() }; } catch (error) {
    return { ...keys, status: 'unverified', reason: error instanceof AcmError ? error.message : 'Source is unreadable.' };
  }
};

export function dailyPlan(policy, device, context, ambient = process.env) {
  const { engine, workspace } = context;
  requireThat(policy.version === 2, 'The Linux Pi and Claude entry requires ACM config version = 2.', 'ASSEMBLY_CONFIG');
  const { assembly } = resolveSelection(policy, device, context);
  const { root, home } = nativeRoot(engine, ambient);
  const { readReference, locateSkill } = assemblyAssets(device);
  const skills = assembly.skills.map(row => outcome(() => selectedSkill(engine, root, home, workspace, locateSkill, row), row));
  const guidance = {}, documents = {};
  for (const kind of ['rules', 'instructions']) {
    const file = assembly[kind]?.file;
    if (!file) continue;
    guidance[kind] = outcome(() => {
      const ref = checkGuide(readReference, kind, file);
      if (engine === 'claude' && kind === 'rules' && real(path.join(root, 'CLAUDE.md')) === ref.canonical) {
        return { status: 'native-candidate' };
      }
      documents[kind] = ref;
      return { status: 'session-append' };
    }, { file });
  }
  const unsupported = {};
  for (const kind of ['mcp', 'subagents', 'workflows']) {
    if (assembly[kind].length) unsupported[kind] = assembly[kind];
  }
  if (assembly.hooks.require_native || assembly.hooks.selection?.length) unsupported.hooks = assembly.hooks;
  const view = {
    engine, ...(context.acmProfile && { env: context.acmProfile }), workspace, verifiedVersion: nativeEngines[engine].version,
    ...guidance, skills: skills.map(({ source, ...row }) => row), unsupported,
  };
  return { view, additions: skills.filter(row => row.source), documents };
}

function warn(view) {
  const rows = view.skills.filter(row => !['native-candidate', 'session-addition'].includes(row.status));
  const pending = view.skills.filter(row => row.status === 'native-candidate').length;
  const groups = [...Object.keys(view.unsupported),
    ...['rules', 'instructions'].filter(kind => view[kind]?.status === 'unverified')];
  const messages = [];
  if (groups.length) messages.push(`unsupported or unverified ACM capabilities: ${groups.join(', ')}`);
  if (rows.length) messages.push(`${rows.length} Skill selections could not be applied`);
  if (pending) messages.push(`${pending} Skill selections use native discovery; effective catalog unverified`);
  if (messages.length) console.error(`ACM ${view.engine}: ${messages.join('. ')}. See acm preview --engine ${view.engine}${view.env ? ` --env ${view.env}` : ''}.`);
}

function managedPiDevice(device, ambient) {
  if (device.engines?.pi?.executable) return { device };
  for (const dir of (ambient.PATH ?? '').split(path.delimiter).filter(p => path.isAbsolute(p))) {
    const launcher = real(path.join(dir, 'pi'));
    if (!launcher) continue;
    const marker = path.join(path.dirname(launcher), '../install/current-version');
    const metadata = present(marker);
    if (path.basename(path.dirname(launcher)) !== 'bin' || !metadata?.isFile()) return { device };
    requireExecutableOutsideWorkspace(device, launcher, marker);
    requireThat(metadata.uid === process.getuid() && metadata.nlink === 1 && metadata.size < 128,
      'Invalid managed Pi version marker.', 'ENGINE_PROBE');
    const version = fs.readFileSync(marker, 'utf8').trim();
    requireThat(/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(version), 'Invalid managed Pi version marker.', 'ENGINE_PROBE');
    // Select the release entry without executing the installer's settings-link repair wrapper.
    const installRoot = path.dirname(marker);
    const executable = path.join(installRoot, 'releases', version, 'node_modules/.bin/pi');
    return { device: { ...device, engines: { ...device.engines, pi: { executable } } }, installRoot };
  }
  return { device };
}

function assemblePi(stage, plan) {
  const args = plan.additions.flatMap(({ source }) => ['--skill', source]);
  if (Object.keys(plan.documents).length) {
    const file = path.join(stage, 'guidance.mjs');
    fs.writeFileSync(file, `import { realpathSync } from 'node:fs';
const documents = ${JSON.stringify(plan.documents, (name, value) => name === 'approval' ? undefined : value)};
export default function (pi) {
  pi.on('before_agent_start', (event) => {
    const context = event.systemPromptOptions;
    for (const [kind, ref] of Object.entries(documents)) {
      if (context.contextFiles.some(file => {
        try { return realpathSync(file.path) === ref.canonical; } catch { return false; }
      })) continue;
      context.sections['acm_' + kind] = ref.body;
    }
  });
}
`, { mode: 0o600 });
    args.push('--extension', file);
  }
  return args;
}

function assembleClaude(stage, plan, ambient) {
  const env = { ...ambient };
  if (plan.additions.length) {
    const dir = path.join(stage, 'plugin');
    fs.mkdirSync(path.join(dir, '.claude-plugin'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.claude-plugin/plugin.json'), JSON.stringify({ name: 'acm-session' }));
    fs.mkdirSync(path.join(dir, 'skills'));
    for (const { id, source } of plan.additions) fs.symlinkSync(path.dirname(source), path.join(dir, 'skills', id));
    env.CLAUDE_CODE_PLUGIN_DIRS = [ambient.CLAUDE_CODE_PLUGIN_DIRS, dir].filter(Boolean).join(path.delimiter);
  }
  const guidance = Object.entries(plan.documents).map(([kind, ref]) => `<acm_${kind}>\n${ref.body}\n</acm_${kind}>`);
  const args = [];
  if (guidance.length) {
    const file = path.join(stage, 'guidance.md');
    fs.writeFileSync(file, guidance.join('\n\n'), { mode: 0o600 });
    args.push('--append-system-prompt-file', file);
  }
  return { args, env };
}

export function probeDaily(device, engine, ambient = process.env) {
  const target = engine === 'pi' ? managedPiDevice(device, ambient) : { device };
  const { version, file, prefix } = probeVersion(target.device, engine, {
    ambient, check: (...files) => requireExecutableOutsideWorkspace(device, ...files),
  });
  return { version, file, prefix, compatible: version === nativeEngines[engine].version, installRoot: target.installRoot };
}

export async function runDaily(policy, device, context, argv, checkConfiguration, ambient = process.env) {
  const { engine, workspace } = context;
  const profile = nativeEngines[engine];
  const spec = probeDaily(device, engine, ambient);
  requireThat(spec.compatible, `${engine} ${spec.version} is unverified. Expected ${profile.version}.`, 'ENGINE_VERSION');
  checkConfiguration();
  const callerEnv = spec.installRoot ? { ...ambient, PI_MANAGED_INSTALL_ROOT: spec.installRoot } : ambient;
  const plan = dailyPlan(policy, device, context, callerEnv);
  const boundary = argv.indexOf('--');
  const options = boundary < 0 ? argv : argv.slice(0, boundary);
  const native = profile.commands.includes(argv[0]) || options.some(arg => /^(?:--help|-h|--version|-v|-V)$/.test(arg) || profile.redirects.test(arg)) ||
    engine === 'claude' && Boolean(ambient.CLAUDE_CODE_SAFE_MODE || ambient.CLAUDE_CODE_RESTRICTED);
  if (native) {
    console.error(`ACM ${engine}: native command or mode selected; ACM session projection is unverified in this mode.`);
    return processExit(spec, argv, { cwd: workspace, env: callerEnv });
  }
  // Caller-supplied Pi resource options can override the collision checks for an additive Skill.
  if (engine === 'pi' && plan.additions.length &&
      options.some(arg => /^(?:--skill|--extension|-e)(?:=|$)/.test(arg))) {
    plan.view.skills = plan.view.skills.map(row => row.status === 'session-addition'
      ? { ...row, status: 'unverified', reason: 'Caller supplied native skill or extension sources.' } : row);
    plan.additions = [];
  }
  const staged = plan.additions.length || Object.keys(plan.documents).length;
  warn(plan.view);
  if (!staged) return processExit(spec, argv, { cwd: workspace, env: callerEnv });
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-native-'));
  try {
    const { args, env } = engine === 'pi' ? { args: assemblePi(stage, plan), env: callerEnv } : assembleClaude(stage, plan, callerEnv);
    checkConfiguration();
    return await processExit(spec, [...args, ...argv], { cwd: workspace, env });
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}
