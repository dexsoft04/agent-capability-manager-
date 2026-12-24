import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { probeVersion } from './adapters.mjs';
import { AcmError, requireThat, resolveSelection } from './config.mjs';
import { checkPiSkillAddition } from './native.mjs';
import { assemblyAssets, hash, normalizedInstruction, requireExecutableOutsideWorkspace } from './plan.mjs';
import { processExit } from './run.mjs';
import { dailyBindings } from './daily-bindings.mjs';

const invocationField = /^(?:disable-model-invocation|"disable-model-invocation"|'disable-model-invocation')[ \t]*:.*$/m;

// Orca 1.4.321 emits these two standalone RPC extensions. They add
// session/compaction callbacks and leave native trust and discovery intact.
const orcaPiExtensions = new Map([
  ['orca-background-work.ts', '3ac6d65bd055dc574bbeec20dcd46ee040cf4febfcb33c169e1706cf9175c25b'],
  ['orca-background-compaction.ts', 'd6738cf55e157b7e29e895011830bcea81cb2b676d92ac99c61dab2d9432f3b9'],
]);

function verifiedPiExtension(file, device) {
  if (!file || !path.isAbsolute(file) || path.basename(path.dirname(file)) !== 'pi-native-chat') return false;
  const digest = orcaPiExtensions.get(path.basename(file));
  if (!digest) return false;
  try {
    if (fs.realpathSync(file) !== file) return false;
    requireExecutableOutsideWorkspace(device, file);
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.size > 8192) return false;
      const bytes = Buffer.alloc(st.size + 1);
      const length = fs.readSync(fd, bytes, 0, bytes.length, 0);
      if (length !== st.size) return false;
      const content = bytes.subarray(0, length);
      return createHash('sha256').update(content).digest('hex') === digest && { file, content };
    } finally {
      fs.closeSync(fd);
    }
  } catch { return false; }
}

const nativeEngines = {
  pi: {
    versions: ['1.11.0'],
    commands: ['install', 'remove', 'uninstall', 'update', 'list', 'config', 'auth', 'mcp'],
    redirects: /^(?:--agent-dir|--no-skills|-ns|--no-extensions|-ne|--export|--list-models|--continue|-c|--resume|-r|--session|--session-id|--fork)(?:=|$)/,
    // Pi can restore extension and trust options when opening a saved session.
    hookSourceOverrides: /^(?:--agent-dir|--extension|-e|--no-extensions|-ne|--approve|-a|--no-approve|-na|--continue|-c|--resume|-r|--session|--fork)(?:=|$)/,
  },
  claude: {
    versions: ['2.1.358', '2.1.357', '2.1.356'],
    commands: ['accept-program', 'agents', 'attach', 'auth', 'auto-mode', 'doctor', 'gateway', 'import', 'install',
      'logs', 'mcp', 'plugin', 'plugins', 'purge', 'respawn', 'rm', 'setup-token', 'stop', 'kill', 'ultrareview', 'update', 'upgrade'],
    redirects: /^(?:--bare|--safe-mode|--restricted|--bg|--remote|--remote-control|--teleport|--continue|-c|--resume|-r|--fork-session|--worktree|-w|--tmux|--plugin-url|--plugin-dir|--disable-slash-commands)(?:=|$)/,
    hookSourceOverrides: /^(?:--settings|--setting-sources|--bare|--safe-mode|--restricted|--plugin-dir|--plugin-url|--worktree|-w|--tmux|--bg|--background|--remote|--remote-control|--teleport|--cloud|--environment|--desktop|--resume|-r|--continue|-c|--from-pr)(?:=|$)/,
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
      userInvocable: flag('user-invocable'), claudeAdditive,
      manualBody: invocationField.test(header)
        ? content.replace(invocationField, 'disable-model-invocation: true')
        : content.replace(/^---[ \t]*\n/, '---\ndisable-model-invocation: true\n') };
  } finally { fs.closeSync(fd); }
}

function skillEntries(engine, root, home, cwd, id) {
  const pi = engine === 'pi';
  const userDirs = pi ? [path.join(root, 'skills'), path.join(home, '.agents/skills')] : [path.join(root, 'skills')];
  const projectDirs = [];
  for (let dir = cwd; dir !== path.dirname(dir); dir = path.dirname(dir)) {
    projectDirs.push(...(pi ? [path.join(dir, '.pi/skills'), path.join(dir, '.agents/skills')] : [path.join(dir, '.claude/skills')]));
  }
  const entries = dirs => [...new Set(dirs.flatMap(dir => [path.join(dir, id, 'SKILL.md'),
    ...(pi ? [path.join(dir, `${id}.md`)] : [])]))].filter(present);
  return { user: entries(userDirs), project: entries(projectDirs) };
}

function selectedSkill(engine, root, home, cwd, locateSkill, { id, mode }) {
  const row = { id, mode };
  const { user, project } = skillEntries(engine, root, home, cwd, id);
  const entries = [...new Set([...user, ...project])];
  const standardPaths = entries.length;
  const asset = locateSkill(id, () => {});
  // Scope prompt filtering to the exact registered ACM library Skill as loaded by Pi's user
  // discovery. A project or package namesake is left to Pi, even if it has the same ID.
  const piUserEntry = engine === 'pi' && asset && user.filter(file => real(file) === asset.file);
  const filter = piUserEntry?.length ? { id, source: asset.file, nativePaths: piUserEntry } : undefined;
  if (mode === 'disabled') {
    if (filter) return { ...row, status: 'prompt-filtered', standardPaths, filter,
      reason: 'The exact Pi user copy is omitted from model discovery. Native commands and other sources remain.' };
    return { ...row, status: 'excluded', standardPaths, reason: standardPaths
      ? 'ACM omits the selection. Independently discovered Skills retain their native behavior.'
      : 'ACM omits the selection. Discovery through native packages or configured paths is separate.' };
  }
  requireThat(asset, 'Skill is missing from the configured libraries.', 'ASSEMBLY_REFERENCE');
  const { name, explicit, userInvocable, claudeAdditive, manualBody } = skillMetadata(asset.file);
  requireThat(name === id, 'Skill name differs from its ACM ID.', 'SKILL_METADATA');
  const command = engine === 'pi' ? `/skill:${id}` : `/acm-session:${id}`;
  const modeMatches = Boolean(explicit) === (mode === 'explicit');
  requireThat(engine === 'pi' || userInvocable !== false, 'Native metadata disables user invocation.', 'SKILL_METADATA');
  if (entries.length) {
    if (entries.some(file => real(file) !== asset.file)) {
      return { ...row, status: 'unverified', reason: 'A standard native path points to a different Skill.', standardPaths };
    }
    if (!modeMatches && mode === 'explicit' && filter) return {
      ...row, status: 'prompt-filtered', standardPaths, filter, command,
      reason: 'The exact Pi user copy is omitted from model discovery. Native manual invocation remains.',
    };
    if (!modeMatches) return { ...row, status: 'unverified',
      reason: 'ACM preserves the invocation metadata of independently discovered native Skills.', standardPaths };
    return { ...row, status: 'native-candidate', standardPaths };
  }
  requireThat(modeMatches || mode === 'explicit', 'ACM does not enable implicit invocation against the source metadata.', 'SKILL_METADATA');
  if (engine === 'pi') checkPiSkillAddition(root, home, cwd, id);
  else requireThat(claudeAdditive, 'New Claude Skills with unverified frontmatter or command expansion stay in the library.', 'SKILL_METADATA');
  return { ...row, status: 'session-addition', command, source: asset.file,
    ...(!modeMatches && { manualBody }) };
}

function checkGuide(readReference, kind, file) {
  const ref = readReference(kind, file);
  const digest = hash(ref.body);
  normalizedInstruction(Buffer.from(ref.body), kind === 'rules' ? 32768 : 8192);
  requireThat(kind === 'rules' || digest === ref.approval,
    'The current instruction content has no device approval.', 'ASSEMBLY_REFERENCE');
  return ref;
}

function claudeHasNativeGuide(root, workspace, file) {
  if (real(path.join(root, 'CLAUDE.md')) === file) return true;
  for (let dir = workspace; ; dir = path.dirname(dir)) {
    if (['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md'].some(name => real(path.join(dir, name)) === file)) return true;
    if (dir === path.dirname(dir)) return false;
  }
}

const outcome = (fn, keys) => {
  try { return { ...keys, ...fn() }; } catch (error) {
    return { ...keys, status: 'unverified', reason: error instanceof AcmError ? error.message : 'Source is unreadable.' };
  }
};

export function dailyPlan(policy, device, context, ambient = process.env, version) {
  const { engine, workspace } = context;
  const verifiedVersions = nativeEngines[engine].versions;
  requireThat(policy.version === 2, 'The Linux Pi and Claude entry requires ACM config version = 2.', 'ASSEMBLY_CONFIG');
  const { assembly } = resolveSelection(policy, device, context);
  const { root, home } = nativeRoot(engine, ambient);
  const assets = assemblyAssets(device);
  const { readReference, locateSkill } = assets;
  const skills = assembly.skills.map(row => outcome(() => selectedSkill(engine, root, home, workspace, locateSkill, row), row));
  const guidance = {}, documents = {};
  for (const kind of ['rules', 'instructions']) {
    const file = assembly[kind]?.file;
    if (!file) continue;
    guidance[kind] = outcome(() => {
      const ref = checkGuide(readReference, kind, file);
      if (engine === 'claude' && claudeHasNativeGuide(root, workspace, ref.canonical)) {
        return { status: 'native-candidate' };
      }
      documents[kind] = ref;
      return { status: 'session-append' };
    }, { file });
  }
  const bindings = dailyBindings(assembly, device, context, { root, home, ambient,
    versions: verifiedVersions, installedVersion: version, assets });
  const unsupported = {};
  if (bindings.mcp.some(row => row.status === 'unverified')) {
    unsupported.mcp = bindings.mcp.filter(row => row.status === 'unverified').map(({ status, reason, ...row }) => row);
  }
  for (const kind of ['subagents', 'workflows']) {
    if (assembly[kind].length) unsupported[kind] = assembly[kind];
  }
  if (bindings.hooks.some(row => row.status === 'unverified')) unsupported.hooks = assembly.hooks;
  const view = {
    engine, ...(context.acmProfile && { env: context.acmProfile }), workspace, verifiedVersions,
    ...guidance, skills: skills.map(({ source, manualBody, filter, ...row }) => row),
    mcp: bindings.mcp, hooks: bindings.hooks, nativeHooksRequired: assembly.hooks.require_native,
    ...(assembly.hooks.require_native && { nativeHookDiscovery: 'preserved' }),
    issues: bindings.problems, unsupported,
  };
  return { view, additions: skills.filter(row => row.source), filters: skills.flatMap(row => row.filter ? [row.filter] : []), documents, bindings };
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

function stageSkill(directory, { id, source, manualBody }) {
  const original = path.dirname(source);
  const target = path.join(directory, id);
  if (manualBody === undefined) {
    fs.symlinkSync(original, target);
  } else {
    fs.mkdirSync(target, { mode: 0o700 });
    fs.writeFileSync(path.join(target, 'SKILL.md'), manualBody, { mode: 0o600 });
    for (const entry of fs.readdirSync(original).filter(name => name !== 'SKILL.md')) {
      fs.symlinkSync(path.join(original, entry), path.join(target, entry));
    }
  }
  return path.join(target, 'SKILL.md');
}

function assemblePi(stage, plan, servers) {
  const args = plan.additions.flatMap(row => ['--skill', row.manualBody === undefined ? row.source : stageSkill(stage, row)]);
  if (Object.keys(plan.documents).length || plan.filters.length || servers.length) {
    const file = path.join(stage, 'guidance.mjs');
    fs.writeFileSync(file, `import { realpathSync } from 'node:fs';
const documents = ${JSON.stringify(plan.documents, (name, value) => name === 'approval' ? undefined : value)};
const filters = new Map(${JSON.stringify(plan.filters.map(row => [row.id, row]))});
const servers = ${JSON.stringify(servers)};
export default function (pi) {
  for (const { id, ...server } of servers) pi.registerMcpServer(id, server);
  pi.on('before_agent_start', (event) => {
    const context = event.systemPromptOptions;
    context.skills = context.skills.filter(skill => {
      const match = filters.get(skill.name);
      if (!match || skill.sourceInfo?.scope !== 'user' || skill.sourceInfo?.origin !== 'top-level' ||
          !['auto', 'local'].includes(skill.sourceInfo?.source) ||
          !match.nativePaths.includes(skill.filePath)) return true;
      try { return realpathSync(skill.filePath) !== match.source; } catch { return true; }
    });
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

function assembleClaude(stage, plan, ambient, servers, argv) {
  const env = { ...ambient };
  if (plan.additions.length) {
    const dir = path.join(stage, 'plugin');
    fs.mkdirSync(path.join(dir, '.claude-plugin'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.claude-plugin/plugin.json'), JSON.stringify({ name: 'acm-session' }));
    fs.mkdirSync(path.join(dir, 'skills'));
    for (const row of plan.additions) stageSkill(path.join(dir, 'skills'), row);
    env.CLAUDE_CODE_PLUGIN_DIRS = [ambient.CLAUDE_CODE_PLUGIN_DIRS, dir].filter(Boolean).join(path.delimiter);
  }
  const guidance = Object.entries(plan.documents).map(([kind, ref]) => `<acm_${kind}>\n${ref.body}\n</acm_${kind}>`);
  const args = [];
  if (guidance.length) {
    const file = path.join(stage, 'guidance.md');
    fs.writeFileSync(file, guidance.join('\n\n'), { mode: 0o600 });
    args.push('--append-system-prompt-file', file);
  }
  if (!servers.length) return { args: [...args, ...argv], env };
  const file = path.join(stage, 'mcp.json');
  const mcpServers = Object.fromEntries(servers.map(({ id, ...server }) => [id, server]));
  fs.writeFileSync(file, JSON.stringify({ mcpServers }), { mode: 0o600 });
  // The native option is variadic. Keep its value away from the caller's positional prompt.
  const separator = argv.indexOf('--');
  const boundary = separator < 0 ? argv.length : separator;
  return { args: [...args, ...argv.slice(0, boundary), '--mcp-config', file, ...argv.slice(boundary)], env };
}

export function probeDaily(device, engine, ambient = process.env) {
  const target = engine === 'pi' ? managedPiDevice(device, ambient) : { device };
  const { version, file, prefix } = probeVersion(target.device, engine, {
    ambient, check: (...files) => requireExecutableOutsideWorkspace(device, ...files),
  });
  return { version, file, prefix, compatible: nativeEngines[engine].versions.includes(version), installRoot: target.installRoot };
}

export function inspectDailyLaunch(plan, argv, ambient, device) {
  const { engine } = plan.view;
  const profile = nativeEngines[engine];
  const boundary = argv.indexOf('--');
  const options = boundary < 0 ? argv : argv.slice(0, boundary);
  const modes = engine === 'pi' ? options.flatMap((arg, index) =>
    arg === '--mode' ? [options[index + 1]] : arg.startsWith('--mode=') ? [arg.slice('--mode='.length)] : []) : [];
  const rpc = modes.length === 1 && modes[0] === 'rpc';
  const extensions = new Map();
  const unchecked = options.filter((arg, index) => {
    const option = /^(?:--extension|-e)(?:=(.*))?$/.exec(arg);
    if (!rpc || !option) return true;
    const entry = verifiedPiExtension(option[1] ?? options[index + 1], device);
    if (!entry) return true;
    const split = option[1] === undefined;
    extensions.set(split ? index + 1 : index, { ...entry, prefix: split ? '' : arg.slice(0, arg.indexOf('=') + 1) });
    return false;
  });
  const utility = profile.commands.includes(argv[0]) || options.some(arg => /^(?:--help|-h|--version|-v|-V)$/.test(arg));
  const restricted = engine === 'claude' &&
    Boolean(ambient.CLAUDE_CODE_SAFE_MODE || ambient.CLAUDE_CODE_RESTRICTED || ambient.CLAUDE_CODE_SIMPLE === '1');
  const native = utility || restricted || options.some(arg => profile.redirects.test(arg));
  const required = [...plan.view.mcp, ...plan.view.hooks].filter(row => row.required);
  // The common requirement preserves native discovery. Exact per-ID bindings
  // are checked separately, without switching the native engine's trust policy.
  const keepNativeHooks = plan.view.nativeHooksRequired || plan.view.hooks.some(row => row.required);
  requireThat(!keepNativeHooks || !(restricted || unchecked.some(arg => profile.hookSourceOverrides.test(arg))),
    'The selected native options change Hook discovery or its project trust context.', 'SESSION_BINDING_REQUIRED');
  if (native) {
    requireThat(utility || !required.length,
      'The selected native mode cannot guarantee the required ACM Hook or MCP bindings.', 'SESSION_BINDING_REQUIRED');
    return { native, options, notice: 'The selected native command or mode has no verified ACM session projection.' };
  }
  requireThat(!plan.view.issues.length, plan.view.issues.join(' '), 'SESSION_BINDING_REQUIRED');
  const stopsBinding = engine === 'pi' ? /^(?:--extension|-e)(?:=|$)/ :
    /^(?:--settings|--setting-sources|--mcp-config|--strict-mcp-config|--add-dir)(?:=|$)/;
  const sourceConflict = unchecked.some(arg => stopsBinding.test(arg));
  const noMcp = engine === 'pi' && unchecked.some(arg => /^--no-mcp(?:=|$)/.test(arg));
  const conflictingOptions = sourceConflict || noMcp;
  requireThat(!(sourceConflict && required.length) && !(noMcp && plan.view.mcp.some(row => row.required)),
    'Caller-supplied native source options prevent verification of required bindings.', 'SESSION_BINDING_REQUIRED');
  return { native, options: unchecked, conflictingOptions, extensions, ...(conflictingOptions &&
    { notice: 'Caller-supplied native source options take precedence over optional ACM bindings.' }) };
}

export async function runDaily(policy, device, context, argv, checkConfiguration, ambient = process.env,
  launchEnvironment = env => env, beforeLaunch) {
  const { engine, workspace } = context;
  const spec = probeDaily(device, engine, ambient);
  const { versions } = nativeEngines[engine];
  requireThat(spec.compatible, `${engine} ${spec.version} is unverified. Expected ${versions.join(' / ')}.`, 'ENGINE_VERSION');
  checkConfiguration();
  const callerEnv = spec.installRoot ? { ...ambient, PI_MANAGED_INSTALL_ROOT: spec.installRoot } : ambient;
  const plan = dailyPlan(policy, device, context, callerEnv, spec.version);
  const { native, options, conflictingOptions, extensions } = inspectDailyLaunch(plan, argv, ambient, device);
  const launch = (args, sourceEnv) => {
    const env = launchEnvironment(sourceEnv);
    inspectDailyLaunch(plan, argv, env, device);
    return processExit(spec, args, { cwd: workspace, env }, beforeLaunch);
  };
  if (native) {
    checkConfiguration();
    return launch(argv, callerEnv);
  }
  const servers = conflictingOptions ? [] : plan.bindings.servers;
  // Caller-supplied Pi resource options can override the collision checks for an additive Skill.
  if (engine === 'pi' && plan.additions.length &&
      options.some(arg => /^(?:--skill|--extension|-e)(?:=|$)/.test(arg))) {
    plan.view.skills = plan.view.skills.map(row => row.status === 'session-addition'
      ? { ...row, status: 'unverified', reason: 'Caller supplied native skill or extension sources.' } : row);
    plan.additions = [];
  }
  const staged = plan.additions.length || plan.filters.length || Object.keys(plan.documents).length || servers.length || extensions.size;
  if (!staged) {
    checkConfiguration();
    plan.bindings.verify();
    return launch(argv, callerEnv);
  }
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-native-'));
  try {
    const piArgv = argv.map((arg, index) => {
      const extension = extensions.get(index);
      if (!extension) return arg;
      const snapshot = path.join(stage, `${index}-${path.basename(extension.file)}`);
      fs.writeFileSync(snapshot, extension.content, { mode: 0o600, flag: 'wx' });
      return extension.prefix + snapshot;
    });
    const { args, env } = engine === 'pi' ? { args: [...assemblePi(stage, plan, servers), ...piArgv], env: callerEnv }
      : assembleClaude(stage, plan, callerEnv, servers, argv);
    checkConfiguration();
    plan.bindings.verify();
    return await launch(args, env);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}
