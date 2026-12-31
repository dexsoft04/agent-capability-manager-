import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { executable, isCompatiblePiVersion, piNativeVersionRange, probeVersion } from './adapters.mjs';
import { AcmError, own, parseConfigJson, parseUserToml, requireThat, resolveSelection } from './config.mjs';
import { checkPiSkillAddition } from './native-verify.mjs';
import { assemblyAssets, hash, normalizedInstruction } from './plan.mjs';
import { assemblySize, libraryOrigin, skillIndexBytes } from './assembly-size.mjs';
import { sameSkillPackage } from './skill-identity.mjs';
import { inspectPiSessionRoles, stagePiSessionRoles } from './pi-session-roles.mjs';
import { claudeSessionPlugin, prepareClaudeAgents, stageClaudeAgents } from './claude-agents.mjs';
import { claudeDiscovery, claudeHasOption, claudeMcpSources } from './claude-discovery.mjs';

const invocationField = /^(?:disable-model-invocation|"disable-model-invocation"|'disable-model-invocation')[ \t]*:.*$/m;

const nativeEngines = {
  pi: { versions: ['1.11.0', '1.12.0'] },
  claude: { versions: ['2.1.358', '2.1.357', '2.1.356'] },
};

const present = file => fs.lstatSync(file, { throwIfNoEntry: false });
function real(file) {
  try { return fs.realpathSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
}

function nativeRoot(engine, ambient) {
  const home = (process.platform === 'win32' ? ambient.USERPROFILE : ambient.HOME) || os.homedir();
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

function skillEntries(engine, root, home, cwd, id, linkedMain) {
  const pi = engine === 'pi';
  const userDirs = pi ? [path.join(root, 'skills'), path.join(home, '.agents/skills')] : [path.join(root, 'skills')];
  const projectDirs = [];
  for (let dir = cwd; dir !== path.dirname(dir); dir = path.dirname(dir)) {
    projectDirs.push(...(pi ? [path.join(dir, '.pi/skills'), path.join(dir, '.agents/skills')] : [path.join(dir, '.claude/skills')]));
  }
  if (linkedMain) projectDirs.push(path.join(linkedMain, '.claude/skills'));
  const entries = dirs => [...new Set(dirs.flatMap(dir => [path.join(dir, id, 'SKILL.md'),
    ...(pi ? [path.join(dir, `${id}.md`)] : [])]))].filter(present);
  const user = entries(userDirs);
  // Workspaces under HOME also encounter the user directory while walking ancestors.
  // Preserve the native user scope for that entry and keep distinct project entries separate.
  return { user, project: entries(projectDirs).filter(file => !user.includes(file)) };
}

function piUserReplacement(root, home, cwd, file, id) {
  if (![path.join(root, 'skills'), path.join(home, '.agents/skills')].some(dir =>
    file === path.join(dir, id, 'SKILL.md'))) return false;
  const snapshot = nativeSnapshot();
  return [path.join(root, 'settings.json'), ...ancestorPaths(cwd, '.pi/settings.json')].every(file => {
    const value = readShape(snapshot, file);
    return ['skills', 'packages'].every(key => value[key] === undefined ||
      (Array.isArray(value[key]) && value[key].length === 0));
  });
}

function selectedSkill(engine, root, home, cwd, locateSkill, { id, mode }, claude, named) {
  const asset = locateSkill(id, () => {});
  const row = { id, mode, origin: libraryOrigin(asset?.kind),
    ...(asset && mode === 'visible' && { indexBytes: skillIndexBytes(asset.file, id) }) };
  const { user, project } = skillEntries(engine, root, home, cwd, id, claude?.main);
  const entries = [...new Set([...user, ...project])];
  const standardPaths = entries.length;
  // Scope prompt filtering to the exact registered ACM library Skill as loaded by Pi's user
  // discovery. A project or package namesake is left to Pi, even if it has the same ID.
  const piUserEntry = engine === 'pi' && asset && user.filter(file => sameSkillPackage(asset.file, real(file)));
  const filter = piUserEntry?.length ? { id, sources: piUserEntry.map(real), nativePaths: piUserEntry } : undefined;
  const claudeUserEntry = engine === 'claude' && asset && user.length === 1 && !project.length &&
    sameSkillPackage(asset.file, real(user[0])) && claude?.overrideAllowed(id);
  if (mode === 'disabled') {
    if (filter) return { ...row, status: 'prompt-filtered', standardPaths, filter,
      reason: 'The exact Pi user copy is omitted from model discovery. Native commands and other sources remain.' };
    if (claudeUserEntry) return { ...row, status: 'prompt-filtered', standardPaths, claudeOverride: 'off' };
    return { ...row, status: 'excluded', standardPaths, reason: standardPaths
      ? 'ACM omits the selection. Independently discovered Skills retain their native behavior.'
      : 'ACM omits the selection. Discovery through native packages or configured paths is separate.' };
  }
  requireThat(asset, 'Skill is missing from the configured libraries.', 'ASSEMBLY_REFERENCE');
  const { name, explicit, userInvocable, claudeAdditive, manualBody } = skillMetadata(asset.file);
  requireThat(name === id, 'Skill name differs from its ACM ID.', 'SKILL_METADATA');
  const command = engine === 'pi' ? `/skill:${id}` : `/${claudeSessionPlugin}:${id}`;
  const modeMatches = Boolean(explicit) === (mode === 'explicit');
  // Claude disables the native slash command when user-invocable is false.
  // https://code.claude.com/docs/en/skills#control-who-invokes-a-skill
  requireThat(engine !== 'claude' || mode !== 'explicit' || userInvocable !== false,
    'Native metadata disables user invocation.', 'SKILL_METADATA');
  if (entries.length) {
    if (entries.some(file => !sameSkillPackage(asset.file, real(file)))) {
      if (engine === 'pi' && named && user.length === 1 && !project.length && entries.length === 1 &&
          modeMatches && (mode === 'explicit' || !skillMetadata(user[0]).explicit) &&
          piUserReplacement(root, home, cwd, user[0], id)) {
        // A native temporary Pi package has precedence over user discovery. Scope
        // the substitution to one identifiable user copy, never project or package paths.
        return { ...row, status: 'session-addition', command, source: asset.file, replaces: user[0] };
      }
      return { ...row, status: 'unverified', reason: 'A standard native path points to a different Skill.', standardPaths };
    }
    if (!modeMatches && mode === 'explicit' && filter) return {
      ...row, status: 'prompt-filtered', standardPaths, filter, command, source: asset.file,
      manualBody, discoverAfterNative: true,
      reason: 'The exact Pi user copy is omitted from model discovery. Native manual invocation remains.',
    };
    if (!modeMatches && mode === 'explicit' && claudeUserEntry) return {
      ...row, status: 'prompt-filtered', standardPaths, command: '/' + id, claudeOverride: 'user-invocable-only',
    };
    if (!modeMatches) return { ...row, status: 'unverified',
      reason: 'ACM preserves the invocation metadata of independently discovered native Skills.', standardPaths };
    return { ...row, status: 'native-candidate', standardPaths,
      ...(engine === 'pi' && { source: asset.file, discoverAfterNative: true }) };
  }
  // Both engines honor disable-model-invocation in Skill frontmatter.
  // https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/skills.md
  // https://code.claude.com/docs/en/skills#control-who-invokes-a-skill
  requireThat(modeMatches || mode === 'explicit', 'ACM does not enable implicit invocation against the source metadata.', 'SKILL_METADATA');
  let discoverAfterNative = false;
  if (engine === 'pi') {
    try { checkPiSkillAddition(root, home, cwd, id); }
    catch (error) {
      if (!(error instanceof AcmError)) throw error;
      discoverAfterNative = true;
    }
  } else requireThat(claudeAdditive, 'New Claude Skills with unverified frontmatter or command expansion stay in the library.', 'SKILL_METADATA');
  return { ...row, status: 'session-addition', ...(userInvocable !== false || engine === 'pi' ? { command } : {}), source: asset.file,
    ...(discoverAfterNative && { discoverAfterNative }),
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

function claudeNativeGuide(root, workspace, file) {
  const user = path.join(root, 'CLAUDE.md');
  if (real(user) === file) return { scope: 'User', file: user };
  for (let dir = workspace; ; dir = path.dirname(dir)) {
    const entry = ['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md'].map(name => path.join(dir, name))
      .find(candidate => real(candidate) === file);
    if (entry) return { scope: 'Project', file: entry };
    if (dir === path.dirname(dir)) return;
  }
}

const outcome = (fn, keys) => {
  try { return { ...keys, ...fn() }; } catch (error) {
    return { ...keys, status: 'unverified', reason: error instanceof AcmError ? error.message : 'Source is unreadable.' };
  }
};

export function prepareNativeSession(policy, device, context, ambient = process.env, nativeGuidance, { argv, claudeVersion } = {}) {
  const { engine, workspace } = context;
  const verifiedVersions = nativeEngines[engine].versions;
  const { assembly } = resolveSelection(policy, device, context);
  const { root, home } = nativeRoot(engine, ambient);
  const assets = assemblyAssets(device);
  const { readReference, locateSkill } = assets;
  const claudeSkills = engine === 'claude' && assembly.skills.length ? claudeSkillSources(root, workspace, ambient, argv) : undefined;
  const skills = assembly.skills.map(row => ({ origin: 'unknown',
    ...outcome(() => selectedSkill(engine, root, home, workspace, locateSkill, row, claudeSkills, context.acmProfile), row) }));
  const guidance = {}, documents = {};
  for (const kind of ['rules', 'instructions']) {
    const file = assembly[kind]?.file;
    if (!file) continue;
    guidance[kind] = outcome(() => {
      const ref = checkGuide(readReference, kind, file);
      const native = engine === 'claude' && claudeNativeGuide(root, workspace, ref.canonical);
      if (native) {
        nativeGuidance?.push({ kind, ...native });
        return { status: 'native-candidate', bytes: Buffer.byteLength(ref.body) };
      }
      documents[kind] = ref;
      return { status: 'session-append', bytes: Buffer.byteLength(ref.body) };
    }, { file });
  }
  const bindings = sessionBindings(assembly, device, context, { root, home, ambient, argv, assets, claudeVersion });
  const claudeAgents = engine === 'claude' && assembly.subagents.length ? prepareClaudeAgents(assembly.subagents, {
    assets, snapshot: nativeSnapshot(), boundedFile, readShape, root, workspace, ambient, argv, version: claudeVersion?.(),
  }) : undefined;
  const unsupported = {};
  if (bindings.mcp.some(row => ['unverified', 'native-unverified'].includes(row.status))) {
    unsupported.mcp = bindings.mcp.filter(row => ['unverified', 'native-unverified'].includes(row.status))
      .map(({ status, reason, ...row }) => row);
  }
  const piRoles = engine === 'pi' && assembly.subagents.length ? inspectPiSessionRoles(assembly.subagents, assets, argv) : undefined;
  const unmappedClaude = claudeAgents?.rows.filter(row => row.status === 'unverified');
  const unavailableRoles = piRoles?.filter(row => row.reason) ?? unmappedClaude ?? assembly.subagents;
  if (unavailableRoles.length) unsupported.subagents = unavailableRoles.map(({ id, mode }) => ({ id, mode }));
  if (assembly.workflows.length) unsupported.workflows = assembly.workflows;
  if (bindings.hooks.some(row => row.status === 'unverified')) unsupported.hooks = assembly.hooks;
  const issues = [...bindings.problems];
  for (const row of piRoles ?? []) if (row.reason) issues.push(`Pi subagent ${row.id}: ${row.reason}`);
  for (const { id, reason } of unmappedClaude ?? []) issues.push(`Subagent ${id}: ${reason}`);
  for (const row of skills) {
    if (row.status === 'unverified') issues.push(`Skill ${row.id}: ${row.reason}`);
  }
  for (const [kind, row] of Object.entries(guidance)) {
    if (row.status === 'unverified') issues.push(`${kind}: ${row.reason}`);
  }
  const size = assemblySize(skills, bindings.mcp, Object.values(guidance));
  const view = {
    engine, ...(context.acmProfile && { env: context.acmProfile }), workspace, verifiedVersions,
    ...(engine === 'pi' && { compatibleVersionRange: piNativeVersionRange }),
    ...guidance, skills: skills.map(({ source, manualBody, filter, claudeOverride, indexBytes, ...row }) => row),
    ...(size && { assemblySize: size }),
    ...(claudeAgents && { subagents: claudeAgents.rows }),
    ...(piRoles && { subagents: piRoles.map(({ projection, ...row }) => row) }),
    mcp: bindings.mcp, hooks: bindings.hooks, nativeHooksRequired: assembly.hooks.require_native,
    ...(assembly.hooks.require_native && { nativeHookDiscovery: 'preserved' }),
    issues, unsupported,
  };
  return { view, additions: skills.filter(row => row.source), filters: skills.flatMap(row => row.filter ? [row.filter] : []),
    claudeOverrides: Object.fromEntries(skills.filter(row => row.claudeOverride).map(({ id, claudeOverride }) => [id, claudeOverride])),
    documents, bindings, ...(claudeAgents && { claudeAgents: claudeAgents.definitions }),
    ...(piRoles && { piRoleProjections: piRoles.flatMap(row => row.projection ? [row.projection] : []) }) };
}

export function managedPiDevice(device, ambient) {
  if (process.platform !== 'linux' || device.engines?.pi?.executable) return { device };
  for (const dir of (ambient.PATH ?? '').split(path.delimiter).filter(p => path.isAbsolute(p))) {
    let launcher;
    try { launcher = real(path.join(dir, 'pi')); }
    catch { return { device, issue: 'The managed Pi entry is unreadable.' }; }
    if (!launcher) continue;
    const marker = path.join(path.dirname(launcher), '../install/current-version');
    let version;
    try {
      const metadata = present(marker);
      if (path.basename(path.dirname(launcher)) !== 'bin' || !metadata?.isFile()) return { device };
      version = fs.readFileSync(marker, 'utf8').trim();
    }
    catch { return { device, issue: 'The managed Pi version marker is unreadable.' }; }
    if (!/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(version)) {
      return { device, issue: 'The managed Pi version marker is invalid.' };
    }
    // Select the release entry without executing the installer's settings-link repair wrapper.
    const installRoot = path.dirname(marker);
    const file = path.join(installRoot, 'releases', version, 'node_modules/.bin/pi');
    const managed = { ...device, engines: { ...device.engines, pi: { executable: file } } };
    try { executable(managed, 'pi', ambient, { probe: false }); }
    catch { return { device, issue: 'The managed Pi release entry is unavailable.' }; }
    return { device: managed, installRoot };
  }
  return { device };
}

function stageSkill(directory, { id, source, manualBody }) {
  const original = path.dirname(source);
  const target = path.join(directory, id);
  if (manualBody === undefined) {
    fs.symlinkSync(original, target, 'junction');
  } else {
    fs.mkdirSync(target, { mode: 0o700 });
    fs.writeFileSync(path.join(target, 'SKILL.md'), manualBody, { mode: 0o600 });
    for (const entry of fs.readdirSync(original).filter(name => name !== 'SKILL.md')) {
      const source = path.join(original, entry);
      const destination = path.join(target, entry);
      if (process.platform !== 'win32') fs.symlinkSync(source, destination);
      else if (fs.statSync(source).isDirectory()) fs.symlinkSync(source, destination, 'junction');
      else fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
    }
  }
  return path.join(target, 'SKILL.md');
}

function assemblePi(stage, plan, servers, argv) {
  const args = [], skillPaths = [];
  const separator = argv.indexOf('--');
  const options = separator === -1 ? argv : argv.slice(0, separator);
  if (options.includes('--no-mcp')) servers = [];
  if (plan.piRoleProjections?.length) {
    args.push('--extension', stagePiSessionRoles(stage, plan.piRoleProjections));
  }
  for (const [index, entry] of (plan.managedHooks?.extensions ?? []).entries()) {
    const loader = path.join(stage, `hook-${index}.mjs`);
    const id = plan.managedHooks.view.rows[index].id;
    fs.writeFileSync(loader, `import { writeSync } from 'node:fs';
export default async function (pi) {
  try {
    const { default: register } = await import(${JSON.stringify(entry)});
    await register(pi);
  } catch {
    writeSync(2, ${JSON.stringify(`Required Pi Hook extension failed to load: ${id}\n`)});
    process.exit(2);
  }
}
`, { mode: 0o600 });
    args.push('--extension', loader);
  }
  const replacements = [];
  for (const row of plan.additions) {
    if (options.includes('--no-skills') || options.includes('-ns')) continue;
    if (row.replaces) { replacements.push(row); continue; }
    if (row.discoverAfterNative && row.manualBody !== undefined && plan.filters.some(filter => filter.id === row.id)) continue;
    const file = row.manualBody === undefined ? row.source : stageSkill(stage, row);
    if (row.discoverAfterNative) skillPaths.push(file);
    else args.push('--skill', file);
  }
  if (replacements.length) {
    const pkg = path.join(stage, 'pi-package');
    const dir = path.join(pkg, 'skills');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const row of replacements) stageSkill(dir, row);
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'acm-session', private: true,
      pi: { skills: ['./skills'] } }), { mode: 0o600 });
    args.push('--extension', pkg);
  }
  if (Object.keys(plan.documents).length || plan.filters.length || plan.bindings.manualSkills.length || servers.length || skillPaths.length) {
    const file = path.join(stage, 'guidance.mjs');
    fs.writeFileSync(file, `import { realpathSync } from 'node:fs';
${plan.filters.length || plan.bindings.manualSkills.length ? "import { formatSkillsForPrompt } from '@earendil-works/pi-coding-agent';" : 'const formatSkillsForPrompt = () => "";'}
const documents = ${JSON.stringify(plan.documents, (name, value) => name === 'approval' ? undefined : value)};
const filters = new Map(${JSON.stringify(plan.filters.map(row => [row.id, row]))});
const manualSkills = new Map(${JSON.stringify(plan.bindings.manualSkills)});
const servers = ${JSON.stringify(servers)};
const skillPaths = ${JSON.stringify(skillPaths)};
const namespace = name => name.toLowerCase().replaceAll('-', '_');
export default function (pi) {
  if (skillPaths.length) pi.on('resources_discover', () => ({ skillPaths }));
  pi.on('before_agent_start', (event) => {
    const registered = pi.getMcpServers?.() ?? [];
    for (const { id, ...server } of servers) {
      if (!registered.some(entry => namespace(entry.name) === namespace(id))) {
        pi.registerMcpServer?.(id, server);
      }
    }
    const context = event.systemPromptOptions;
    const pending = Object.entries(documents).filter(([, ref]) =>
      !context?.contextFiles?.some(file => {
        try { return realpathSync(file.path) === ref.canonical; } catch { return false; }
      }));
    const current = context?.skills ?? [];
    const selected = current.filter(skill => {
      const source = manualSkills.get(skill.name);
      if (source) {
        try { if (realpathSync(skill.filePath) === source) return false; } catch {}
      }
      const match = filters.get(skill.name);
      if (!match || skill.sourceInfo?.scope !== 'user' || skill.sourceInfo?.origin !== 'top-level' ||
          !['auto', 'local'].includes(skill.sourceInfo?.source) ||
          !match.nativePaths.includes(skill.filePath)) return true;
      try { return !match.sources.includes(realpathSync(skill.filePath)); } catch { return true; }
    });
    if (!context?.sections) {
      const guidance = pending.map(([, ref]) => ref.body).join('\\n\\n');
      if (typeof event.systemPrompt !== 'string') return;
      let prompt = event.systemPrompt;
      // Pi 0.x exposes the native inputs but only accepts a rendered prompt
      // override. Replace exactly the native skill block, not other guidance.
      if (selected.length !== current.length) {
        const original = formatSkillsForPrompt(current);
        const start = original ? prompt.indexOf(original) : -1;
        if (start >= 0 && start === prompt.lastIndexOf(original)) {
          prompt = prompt.slice(0, start) + formatSkillsForPrompt(selected) + prompt.slice(start + original.length);
        } else if (original && prompt.includes('<available_skills>')) {
          console.error('ACM cannot enforce the selected Pi Skill index without replacing unrelated prompt content.');
          process.exit(2);
        }
      }
      if (guidance) prompt += '\\n\\n' + guidance;
      if (prompt !== event.systemPrompt) return { systemPrompt: prompt };
      return;
    }
    context.skills = selected;
    for (const [kind, ref] of pending) {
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
  const dir = path.join(stage, 'plugin');
  const { args = [], pluginAgents } = stageClaudeAgents(stage, dir, plan.claudeAgents, argv);
  if (plan.additions.length || pluginAgents) {
    fs.mkdirSync(path.join(dir, '.claude-plugin'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir, '.claude-plugin/plugin.json'), JSON.stringify({ name: claudeSessionPlugin }), { mode: 0o600 });
    if (plan.additions.length) {
      fs.mkdirSync(path.join(dir, 'skills'), { mode: 0o700 });
      for (const row of plan.additions) stageSkill(path.join(dir, 'skills'), row);
    }
    env.CLAUDE_CODE_PLUGIN_DIRS = [ambient.CLAUDE_CODE_PLUGIN_DIRS, dir].filter(Boolean).join(path.delimiter);
  }
  const guidance = Object.entries(plan.documents).map(([kind, ref]) => `<acm_${kind}>\n${ref.body}\n</acm_${kind}>`);
  if (plan.managedHooks?.settings || Object.keys(plan.claudeOverrides).length && !argv.some(arg => arg === '--settings' || arg.startsWith('--settings='))) {
    const settings = path.join(stage, 'skill-settings.json');
    fs.writeFileSync(settings, JSON.stringify({ ...(Object.keys(plan.claudeOverrides).length && { skillOverrides: plan.claudeOverrides }),
      ...(plan.managedHooks?.settings && { hooks: plan.managedHooks.settings }) }), { mode: 0o600 });
    args.push('--settings', settings);
  }
  if (guidance.length) {
    const file = path.join(stage, 'guidance.md');
    fs.writeFileSync(file, guidance.join('\n\n'), { mode: 0o600 });
    args.push('--append-system-prompt-file', file);
  }
  const separator = argv.indexOf('--');
  const boundary = separator < 0 ? argv.length : separator;
  const suppliedOptions = argv.slice(0, boundary);
  if (!servers.length || suppliedOptions.some(arg => arg === '--mcp-config' || arg.startsWith('--mcp-config=') ||
    arg === '--strict-mcp-config' || arg === '-w' || arg === '--worktree' || arg.startsWith('--worktree='))) {
    return { args: [...args, ...argv], env };
  }
  const file = path.join(stage, 'mcp.json');
  const mcpServers = Object.fromEntries(servers.map(({ id, ...server }) => [id, server]));
  fs.writeFileSync(file, JSON.stringify({ mcpServers }), { mode: 0o600 });
  // The native option is variadic. Keep its value away from the caller's positional prompt.
  return { args: [...args, ...argv.slice(0, boundary), '--mcp-config', file, ...argv.slice(boundary)], env };
}

export function probeNativeSession(target, engine, ambient) {
  const { version, file, prefix } = probeVersion(target.device, engine, { ambient });
  const compatible = engine === 'pi' ? isCompatiblePiVersion(version) : nativeEngines[engine].versions.includes(version);
  return { version, file, prefix, compatible, installRoot: target.installRoot };
}

export async function launchNativeSession(plan, engine, argv, ambient, launch) {
  const { servers } = plan.bindings;
  const staged = plan.additions.length || plan.filters.length || plan.bindings.manualSkills.length || Object.keys(plan.documents).length ||
    Object.keys(plan.claudeOverrides ?? {}).length || servers.length || plan.managedHooks ||
    Object.keys(plan.claudeAgents ?? {}).length || plan.piRoleProjections?.length;
  if (!staged) return launch(argv, ambient);
  let stage, invocation;
  const cleanup = () => {
    if (stage) {
      try { fs.rmSync(stage, { recursive: true, force: true }); }
      catch { /* Session staging is disposable. */ }
    }
  };
  try {
    stage = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-native-'));
    invocation = engine === 'pi' ? { args: [...assemblePi(stage, plan, servers, argv), ...argv], env: ambient }
      : assembleClaude(stage, plan, ambient, servers, argv);
  } catch (error) {
    cleanup();
    if (plan.managedHooks) throw new AcmError('MANAGED_HOOKS', 'Unable to stage the required native Hook arguments.');
    return launch(argv, ambient);
  }
  try {
    return await launch(invocation.args, invocation.env);
  } finally {
    cleanup();
  }
}

const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
const check = (condition, reason) => requireThat(condition, reason, 'SESSION_BINDING');
const digest = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const nameKey = (name) => name.toLowerCase().replaceAll('-', '_');
const exists = (value) => !!value && Object.keys(value).length > 0;
const boundedFile = (file, limit) => {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    check(stat.isFile() && stat.nlink === 1 && stat.size <= limit, 'Native binding source is not a bounded regular file.');
    const bytes = fs.readFileSync(fd);
    check(bytes.length === stat.size, 'Native binding source changed while reading.');
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
};

function nativeSnapshot() {
  const inspect = (file) => {
    const st = fs.lstatSync(file, { throwIfNoEntry: false });
    if (st) check(!st.isSymbolicLink() && fs.realpathSync(file) === file, 'Native binding source is a symbolic link or alias.');
    return st;
  };
  return { inspect };
}

// Keep object keys, array shape, and booleans. Never decode text values from native configuration.
// The binding planner needs names and policy presence, never native commands, headers or tokens.
function readShape(snapshot, file) {
  if (!snapshot.inspect(file)) return {};
  const json = boundedFile(file, 512 * 1024).toString('utf8');
  const shape = json.replace(/"(?:[^"\\]|\\[\s\S])*"(\s*:)?|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g, (token, key) => key ? token : 'null');
  const result = parseConfigJson(shape, 'native configuration names');
  check(object(result), 'Native configuration shape is unsupported.');
  return result;
}

function claudeSkillSources(root, workspace, ambient, argv = []) {
  const snapshot = nativeSnapshot();
  try {
    const { main, settings } = claudeDiscovery(snapshot, boundedFile, root, workspace, ambient, argv);
    let overrides;
    return { main, overrideAllowed(id) {
      if (claudeHasOption(argv, ['--settings', '--setting-sources'])) return false;
      try {
        overrides ??= settings.flatMap(file => Object.keys(readShape(snapshot, file).skillOverrides ?? {}));
        return !overrides.some(name => name.toLowerCase() === id);
      } catch { return false; }
    } };
  } catch { return undefined; }
}

function ancestorPaths(workspace, relative) {
  const paths = [];
  for (let dir = workspace; ; dir = path.dirname(dir)) {
    paths.push(path.join(dir, relative));
    if (dir === path.dirname(dir)) return paths;
  }
}

function piSources(snapshot, root, workspace) {
  snapshot.inspect(root);
  const settings = [path.join(root, 'settings.json'), ...ancestorPaths(workspace, '.pi/settings.json')];
  for (const source of settings) {
    check(!fs.lstatSync(source, { throwIfNoEntry: false })?.isSymbolicLink(),
      'Pi native settings are redirected; their extensions may own this MCP ID.');
    const config = readShape(snapshot, source);
    check(!exists(config.extensions) && !exists(config.packages), 'Pi settings contain extension/package rules; native sources remain in control.');
  }
  const extensions = [path.join(root, 'extensions'), ...ancestorPaths(workspace, '.pi/extensions')];
  // The filesystem loaders have priority over the CLI extension. An extension pack can also register servers.
  const dynamic = extensions.some(dir => snapshot.inspect(dir) && fs.readdirSync(dir).length > 0);
  const user = Object.keys(readShape(snapshot, path.join(root, 'mcp.json')).mcpServers ?? {});
  const project = ancestorPaths(workspace, '.pi/mcp.json').flatMap(file => Object.keys(readShape(snapshot, file).mcpServers ?? {}));
  return { dynamic, names: { user, project } };
}

function sessionBindings(assembly, device, { engine, workspace }, { root, home, ambient, argv, assets, claudeVersion }) {
  const requested = { mcp: assembly.mcp, hooks: assembly.hooks.selection ?? [] };
  const snapshot = nativeSnapshot();
  const advisory = nativeSnapshot();
  const problems = [], servers = [];
  let mapped, source, native;
  const contract = () => {
    if (mapped) return mapped;
    const base = assets.sourceRoot('session-bindings');
    check(base, 'No device session binding directory.');
    const file = path.join(base, `${device.platform}-${engine}.toml`);
    check(snapshot.inspect(file), 'No binding for this platform and engine.');
    assets.trust(file);
    const data = parseUserToml(boundedFile(file, 64 * 1024), 'native session binding');
    check(data.version === 1 && (data.engine_version === undefined || typeof data.engine_version === 'string') && Object.keys(data).every(k =>
      ['version', 'engine_version', 'mcp', 'hooks', 'manual_skills'].includes(k)) &&
      ['mcp', 'hooks', 'manual_skills'].every(k => !own(data, k) || object(data[k])),
      'Invalid session binding schema.');
    return mapped = data;
  };
  const sources = () => native ??= engine === 'pi' ? piSources(advisory, root, workspace)
    : claudeMcpSources(advisory, boundedFile, readShape, root, home, workspace, ambient, argv, claudeVersion);
  const definitions = () => {
    if (source) return source;
    const base = assets.sourceRoot('mcp');
    check(base, 'No trusted MCP definition root.');
    const file = path.join(base, 'config.toml');
    check(snapshot.inspect(file), 'Trusted MCP definition file is missing.');
    assets.trust(file);
    const bytes = boundedFile(file, 64 * 1024);
    // This root contains operator-reviewed commands and optional variable names, never credential values.
    check(bytes.toString('utf8').split(/\r?\n/).every(line => /^[ \t]*(?:#.*)?$/.test(line) ||
      /^[ \t]*\[mcp_servers\.(?:[A-Za-z0-9_-]+|"[A-Za-z0-9_-]+")\][ \t]*(?:#.*)?$/.test(line) ||
      /^[ \t]*command[ \t]*=[ \t]*"(?:[^"\\]|\\.)*"[ \t]*(?:#.*)?$/.test(line) ||
      /^[ \t]*env_vars[ \t]*=[ \t]*\[[A-Za-z0-9_", \t]*\][ \t]*(?:#.*)?$/.test(line)),
    'First-use registration requires stdio commands and optional environment variable names.');
    const data = parseUserToml(bytes, 'native MCP definitions');
    check(object(data.mcp_servers), 'Trusted MCP definition table is missing.');
    return source = data.mcp_servers;
  };
  const manualSkills = [];
  if (engine === 'pi') {
    let entries;
    try { entries = contract().manual_skills; } catch {}
    for (const [id, binding] of Object.entries(entries ?? {})) {
      try {
        check(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) && object(binding) &&
          Object.keys(binding).length === 3 && typeof binding.workspace === 'string' &&
          path.isAbsolute(binding.workspace) && typeof binding.file === 'string' &&
          path.isAbsolute(binding.file) && digest(binding.sha256), 'Invalid Pi manual skill binding.');
        if (binding.workspace !== workspace) continue;
        const file = binding.file;
        check(file === path.join(workspace, 'skills', id, 'SKILL.md') &&
          snapshot.inspect(file)?.isFile() && hash(boundedFile(file, 1024 * 1024)) === binding.sha256 &&
          skillMetadata(file).name === id, 'The reviewed Pi project skill path or content changed.');
        manualSkills.push([id, file]);
      } catch (error) {
        problems.push(`Pi project Skill ${id}: ${error instanceof AcmError ? error.message : 'Source is unreadable.'}`);
      }
    }
  }
  function resolveMcp(id, target, bindings) {
    const aliases = Object.keys(bindings).filter(name => nameKey(name) === nameKey(id));
    check(aliases.length === 1, 'MCP binding name is ambiguous.');
    check(object(target) && Object.keys(target).every(key => ['command_sha256', 'exposure'].includes(key)) && digest(target.command_sha256) &&
      (target.exposure === undefined || engine === 'pi' && ['deferred', 'direct', 'codemode'].includes(target.exposure)), 'Invalid native MCP target binding.');
    if (engine === 'claude' && argv && claudeHasOption(argv, ['--mcp-config', '--strict-mcp-config'])) {
      return { status: 'native-option-preserved', reason: 'Caller MCP options own native session registration.' };
    }
    let actual;
    try { actual = sources(); } catch (error) {
      if (engine !== 'pi') return { status: 'native-unverified', reason: error instanceof AcmError ? error.message : 'Native discovery remains with the engine.' };
      actual = { names: {} };
    }
    const nativeScopes = Object.keys(actual.names).filter(scope => actual.names[scope].some(name => nameKey(name) === nameKey(id)));
    if (nativeScopes.length) return { status: 'native-conflict-kept', nativeScopes, reason: 'An independent native MCP declaration has priority.' };
    const definitionsById = definitions();
    const server = own(definitionsById, id) && definitionsById[id];
    check(object(server) && Object.keys(server).every(key => ['command', 'env_vars'].includes(key)) &&
      typeof server.command === 'string' && path.isAbsolute(server.command),
      'First-use registration requires an absolute stdio command with device-owned defaults.');
    check(server.env_vars === undefined || (Array.isArray(server.env_vars) &&
      server.env_vars.every(name => typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name))),
      'MCP environment forwarding accepts variable names only.');
    assets.trust(server.command);
    check(snapshot.inspect(server.command)?.isFile(), 'MCP command is not a verified regular file.');
    fs.accessSync(server.command, fs.constants.X_OK);
    const bytes = boundedFile(server.command, 16 * 1024 * 1024);
    check(hash(bytes) === target.command_sha256, 'MCP command content differs from the reviewed native target.');
    check(!servers.some(row => row.command === server.command), 'Another selected MCP binding uses the same command.');
    servers.push({ id, command: server.command, ...(engine === 'pi' && { exposure: target.exposure ?? 'deferred' }) });
    const inactiveMainDeclaration = actual.inactiveMainProject?.some(name => nameKey(name) === nameKey(id));
    return { status: 'session-mcp-configured', ...(inactiveMainDeclaration && { nativeNote: 'Main checkout .mcp.json is outside this Claude worktree scope.' }) };
  }
  function resolveHook(target) {
    check(object(target) && digest(target.sha256), 'Hook binding needs the exact reviewed native source digest.');
    if (engine === 'pi') {
      check(Object.keys(target).every(key => ['extension', 'sha256'].includes(key)) &&
        typeof target.extension === 'string' && /^[a-zA-Z0-9_-]+\.(?:js|mjs|ts)$/.test(target.extension), 'Pi Hook binding must name an existing native user extension.');
      const directory = path.join(root, 'extensions');
      snapshot.inspect(root);
      check(snapshot.inspect(directory)?.isDirectory(), 'Pi native Hook directory is missing.');
      const file = path.join(directory, target.extension);
      check(snapshot.inspect(file)?.isFile(), 'Pi native Hook source is missing.');
      assets.trust(file);
      check(hash(boundedFile(file, 1024 * 1024)) === target.sha256, 'Pi native Hook source differs.');
    } else {
      check(Object.keys(target).every(key => ['event', 'group', 'handler', 'sha256'].includes(key)) &&
        typeof target.event === 'string' && /^[A-Z][A-Za-z]+$/.test(target.event) &&
        [target.group, target.handler].every(n => Number.isInteger(n) && n >= 0), 'Claude Hook binding requires the native event, group and handler index.');
      const file = path.join(root, 'settings.json');
      check(snapshot.inspect(file)?.isFile() && hash(boundedFile(file, 512 * 1024)) === target.sha256, 'Claude native Hook source is missing or differs.');
      assets.trust(file);
      const row = readShape(snapshot, file).hooks?.[target.event]?.[target.group]?.hooks?.[target.handler];
      check(object(row) && own(row, 'type'), 'Claude native Hook does not occupy the reviewed position.');
    }
    const nativeTarget = engine === 'pi' ? { extension: target.extension } :
      { event: target.event, group: target.group, handler: target.handler };
    return { status: 'native-hook-matched', nativeTarget };
  }
  const results = {};
  for (const [kind, rows] of Object.entries(requested)) {
    results[kind] = rows.map(row => {
      if (row.mode === 'disabled') return { ...row, status: 'session-omitted' };
      let result;
      try {
        const bindings = contract()[kind];
        check(bindings && own(bindings, row.id), 'No native target for this selection.');
        result = kind === 'mcp' ? resolveMcp(row.id, bindings[row.id], bindings) : resolveHook(bindings[row.id]);
      } catch (error) {
        result = { status: 'unverified', reason: error instanceof AcmError ? error.message : 'The native source is unreadable.' };
      }
      if (['unverified', 'native-unverified'].includes(result.status)) {
        problems.push(`${device.platform}/${engine} ${kind} ${row.id}: ${result.reason}`);
      }
      return { ...row, ...result };
    });
  }
  return { ...results, problems, servers, manualSkills };
}
