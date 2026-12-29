import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { AcmError, isId, isRelative, own, parseConfigJson, parseUserToml, requireThat, tomlLiteral } from './config.mjs';
import { codexHookEvents, codexHookMatcherEvents, verifyNativeHooks } from './codex-hooks.mjs';
import { parentDirs } from './native-discovery.mjs';
import { isCompatiblePiVersion, piNativeVersionRange } from './adapters.mjs';

// Native Hook delivery is verified separately from ordinary engine sessions.
const hookVersions = { codex: '0.180.0', claude: '2.1.358' };
const sessionFlags = '/<session-flags>/config.toml';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const table = value => value && typeof value === 'object' && !Array.isArray(value);
const fields = (value, allowed) => table(value) && Object.keys(value).every(key => allowed.includes(key));
const check = (condition, reason) => requireThat(condition, reason, 'MANAGED_HOOKS');
const text = (value, limit) => typeof value === 'string' && value.trim() && value.length <= limit && !value.includes('\0');

export function selectManagedHooks(hooks, engine, device, ambient) {
  const localScopes = device.managedHookAccounts?.[engine];
  const sharedScopes = engine === 'codex' && hooks.codex_accounts;
  if (!localScopes && !sharedScopes) return { ids: hooks.managed?.[engine] };
  check(!localScopes || !sharedScopes && !hooks.managed?.[engine]?.length,
    'Choose managed Hooks for this engine in either device accounts or env configuration.');
  const [key, folder] = engine === 'codex' ? ['CODEX_HOME', '.codex'] : ['CLAUDE_CONFIG_DIR', '.claude'];
  const root = ambient[key] || (ambient.HOME && path.join(ambient.HOME, folder));
  check(root && path.isAbsolute(root), 'Cannot verify the effective managed Hook account home.');
  const scopes = localScopes ?? Object.fromEntries(Object.entries(sharedScopes)
    .map(([name, ids]) => [name, { home: device.hookCodexHomes?.[name], ids }]));
  const entries = Object.entries(scopes).map(([name, { home, ids }]) => {
    check(home && path.resolve(home) === home && fs.statSync(home, { throwIfNoEntry: false })?.isDirectory() && fs.realpathSync(home) === home,
      `Managed Hook account ${name} needs a canonical device home binding.`);
    return { name, home, ids };
  });
  check(new Set(entries.map(entry => entry.home)).size === entries.length, 'Managed Hook account home bindings overlap.');
  const canonical = fs.existsSync(root) ? fs.realpathSync(root) : root;
  const match = entries.find(entry => entry.home === canonical);
  check(!match || root === canonical, 'Managed Hooks need the canonical account home.');
  return { ids: match?.ids ?? [], account: match?.name ?? (sharedScopes ? 'unbound' : undefined) };
}

export function omitIdenticalCodexHookArgs(nativeArgs, managedArgs) {
  const managedOverrides = new Set(managedArgs.filter((_, index) => index % 2 === 1));
  const remaining = [];
  for (let index = 0; index < nativeArgs.length; index++) {
    const arg = nativeArgs[index];
    const next = nativeArgs[index + 1];
    if (arg === '-c' && next?.startsWith('hooks.')) {
      if (!managedOverrides.has(next)) return;
      index++;
    } else {
      remaining.push(arg);
    }
  }
  return remaining;
}
const localFile = (file, absent = false) => {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat && absent) return false;
  check(stat?.isFile() && stat.nlink === 1 && fs.realpathSync(file) === file && stat.size <= 512 * 1024,
    'A native Hook configuration is not a bounded, canonical file.');
  return true;
};

function nativeConfig(file) {
  return readNativeConfig(file, path.extname(file));
}

function readNativeConfig(file, format) {
  if (!localFile(file, true)) return {};
  const bytes = fs.readFileSync(file);
  return format === '.toml' ? parseUserToml(bytes, 'native Hook settings') : parseConfigJson(bytes.toString('utf8'), 'native Hook settings');
}

function nativeDirs(workspace) {
  const dirs = parentDirs(workspace);
  const project = dirs.find(dir => fs.lstatSync(path.join(dir, '.git'), { throwIfNoEntry: false }));
  if (!project) return dirs;
  const git = path.join(project, '.git');
  const stat = fs.lstatSync(git);
  check(!stat.isSymbolicLink(), 'The Git project uses a redirected discovery root.');
  const scoped = dirs.slice(0, dirs.indexOf(project) + 1);
  if (stat.isDirectory()) return scoped;
  check(localFile(git) && stat.size <= 4096, 'Unrecognized linked worktree metadata.');
  const [, gitdir] = /^gitdir: (.+)\n?$/.exec(fs.readFileSync(git, 'utf8')) ?? [];
  check(gitdir, 'Unrecognized linked worktree metadata.');
  const pointer = path.resolve(project, gitdir, 'commondir');
  check(localFile(pointer) && fs.lstatSync(pointer).size <= 4096, 'Unrecognized linked worktree common directory.');
  const common = path.resolve(path.dirname(pointer), fs.readFileSync(pointer, 'utf8').trim());
  check(path.basename(common) === '.git' && fs.lstatSync(common, { throwIfNoEntry: false })?.isDirectory(),
    'The linked worktree has no standard main checkout for Hook discovery.');
  return [...new Set([...scoped, ...scoped.map(dir => path.join(path.dirname(common), path.relative(project, dir)))])];
}

function knownNativeOptions(argv, engine, workspace) {
  const end = argv.indexOf('--');
  const options = argv.slice(0, end < 0 ? argv.length : end);
  const valueOf = names => options.flatMap((part, i) => {
    const name = names.find(key => part === key || part.startsWith(key + '=') || key.length === 2 && part.startsWith(key));
    if (!name) return [];
    const value = part === name ? options[i + 1] : part.slice(name.length).replace(/^=/, '');
    check(value && !value.startsWith('-'), `Native option ${name} has no verifiable value.`);
    return [value];
  });
  const has = (...keys) => options.some(part => keys.some(key => part === key || part.startsWith(key + '=')));
  if (engine === 'codex') {
    check(!has('--ignore-user-config', '--remote', '--dangerously-bypass-hook-trust'), 'Native arguments change Codex Hook discovery or trust.');
    const server = options.indexOf('app-server');
    check(server === -1 || !['proxy', 'daemon'].includes(options[server + 1]), 'Managed Hooks require a fresh local Codex server.');
    check(valueOf(['--cd', '-C']).every(dir => path.resolve(workspace, dir) === workspace), 'Native --cd changes managed Hook scope.');
    check(!valueOf(['--disable']).includes('hooks'), 'Native arguments disable Codex Hooks.');
    const overrides = valueOf(['--config', '-c']);
    for (const override of overrides) {
      const delimiter = override.indexOf('=');
      check(delimiter > 0, 'Native Codex config override has no verifiable key.');
      const key = parseUserToml(Buffer.from(override.slice(0, delimiter) + '=true'), 'native launch override key');
      check(!Object.keys(key).some(name => ['allow_managed_hooks_only', 'plugins'].includes(name)) && key.features !== true &&
        !own(key.features, 'hooks') && !own(key.features, 'plugins'), 'Native arguments change Codex Hook discovery.');
      if (!own(key, 'hooks')) continue;
      const parsed = parseUserToml(Buffer.from(override), 'native Hook state override');
      check(fields(parsed.hooks, ['state']) && table(parsed.hooks.state) &&
        Object.keys(parsed.hooks.state).every(name => !name.startsWith(sessionFlags + ':')),
      'Native hooks.state changes ACM session Hook definitions or approval.');
    }
    const profiles = valueOf(['--profile', '-p']);
    check(profiles.length <= 1 && profiles.every(profile => isRelative(profile) && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(profile)),
      'Native Codex profile is ambiguous.');
    return { profile: profiles[0] };
  }
  if (engine === 'claude') {
    check(!has('--settings', '--setting-sources', '--bare', '--plugin-dir', '--plugin-url', '--worktree', '-w',
      '--cloud', '--teleport', '--remote-control', '--background', '--bg'),
      'Native Claude options conflict with the verified Hook settings or workspace scope.');
    return {};
  }
  check(!has('--agent-dir', '--no-extensions', '-ne'), 'Native Pi options change extension discovery.');
  return { extensions: valueOf(['--extension', '-e']) };
}

function packageFiles(manifest, ids, base, root, assets) {
  check(table(manifest.files) && Object.keys(manifest.files).length > 0 && Object.keys(manifest.files).length <= 128,
    'The managed Hook manifest must pin the files used by its Hooks.');
  const files = new Map();
  for (const [name, digest] of Object.entries(manifest.files)) {
    check(isRelative(name) && /^[a-f0-9]{64}$/.test(digest), 'Invalid Hook asset path or digest.');
    const file = path.join(base, name);
    assets.trust(file);
    check(sha256(assets.readAsset(base, name)) === digest, `Managed Hook asset changed: ${name}.`);
    files.set(name, file);
  }
  if (manifest.assetLinks !== undefined) {
    check(table(manifest.assetLinks) && Object.keys(manifest.assetLinks).length <= 64, 'Invalid managed Hook asset links.');
    for (const [relative, destination] of Object.entries(manifest.assetLinks)) {
      check(isRelative(relative) && isRelative(destination), 'Invalid managed Hook asset link.');
      const link = path.join(base, relative);
      const target = path.join(base, destination);
      assets.trustDirectory(path.dirname(link));
      if (!files.has(destination)) {
        check([...files.keys()].some(name => name.startsWith(destination + '/')), 'A managed Hook directory link has no reviewed files.');
        assets.trustDirectory(target);
      }
      check(fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() && fs.realpathSync(link) === target,
        `Managed Hook asset link changed: ${relative}.`);
    }
  }
  for (const [field, required] of [['executables', true], ['absentFiles', false]]) {
    if (!own(manifest, field)) continue;
    check(Array.isArray(manifest[field]) && manifest[field].length <= 64 && manifest[field].every(isRelative),
      `Invalid managed Hook ${field}.`);
    for (const relative of manifest[field]) {
      if (required) {
        check(files.has(relative) && (fs.statSync(files.get(relative)).mode & 0o100), `Managed Hook executable mode changed: ${relative}.`);
      } else {
        const file = path.join(base, relative);
        assets.trustDirectory(path.dirname(file));
        check(!fs.lstatSync(file, { throwIfNoEntry: false }), `Unexpected managed Hook asset: ${relative}.`);
      }
    }
  }
  if (manifest.nativeFiles !== undefined) {
    check(table(manifest.nativeFiles), 'Invalid managed Hook native path bindings.');
    for (const [native, binding] of Object.entries(manifest.nativeFiles)) {
      const name = typeof binding === 'string' ? binding : binding?.file;
      check(isRelative(native) && files.has(name), 'Invalid managed Hook native path binding.');
      if (typeof binding !== 'string') {
        check(fields(binding, ['file', 'ids']) && Array.isArray(binding.ids) && binding.ids.length && binding.ids.every(isId),
          'Invalid managed Hook native path scope.');
        if (!binding.ids.some(id => ids.includes(id))) continue;
      }
      const file = path.join(root, native);
      check(fs.realpathSync(file) === files.get(name), `Native Hook asset no longer resolves to its reviewed source: ${native}.`);
    }
  }
  return files;
}

const claudeEvents = new Set(['SessionStart', 'Setup', 'UserPromptSubmit', 'UserPromptExpansion', 'InstructionsLoaded', 'PreToolUse',
  'PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'Notification', 'Stop', 'StopFailure', 'SubagentStart', 'SubagentStop',
  'PreCompact', 'PostCompact', 'SessionEnd', 'CwdChanged', 'FileChanged', 'WorktreeCreate', 'WorktreeRemove', 'ConfigChange',
  'TaskCompleted', 'TeammateIdle', 'Elicitation', 'ElicitationResult', 'PostToolBatch', 'PreSkillShellCommand', 'MessageDisplay']);

function commandGroups(manifest, engine, ids) {
  const language = engine === 'codex' ? codexHookEvents : claudeEvents;
  const selected = new Map(ids.map(id => [id, []]));
  const hooks = {};
  const retired = new Map();
  const identities = new Set();
  check(table(manifest.groups), 'Managed Hook matcher groups are missing.');
  for (const [event, groups] of Object.entries(manifest.groups)) {
    check(language.has(event) && Array.isArray(groups) && groups.length <= 64, `Unsupported managed Hook event: ${event}.`);
    const projected = [];
    for (const [slot, row] of groups.entries()) {
      check(fields(row, ['id', 'matcher', 'hooks', 'replaces']) && isId(row.id) && Array.isArray(row.hooks) && row.hooks.length > 0 && row.hooks.length <= 16 &&
        (!own(row, 'matcher') || typeof row.matcher === 'string' && row.matcher.length <= 512 && !/[\x00-\x1f\x7f]/.test(row.matcher)),
      `Invalid matcher group for ${event}.`);
      const { id, replaces, ...group } = row;
      check(engine !== 'codex' || group.matcher === undefined || codexHookMatcherEvents.has(event),
        `Codex does not apply a matcher on ${event}.`);
      if (!selected.has(id)) {
        if (engine === 'codex') projected.push({ hooks: [] });
        continue;
      }
      if (replaces !== undefined) {
        check(Array.isArray(replaces) && replaces.length === group.hooks.length && replaces.every(previous =>
          fields(previous, ['command', 'args']) && text(previous.command, 24 * 1024) &&
          (!own(previous, 'args') || engine === 'claude' && Array.isArray(previous.args) &&
            previous.args.every(arg => typeof arg === 'string' && !arg.includes('\0')))), `Invalid original command for ${event}.`);
        retired.set(event, [...(retired.get(event) ?? []), ...replaces]);
      }
      for (const handler of group.hooks) {
        check(table(handler) && handler.type === 'command' && text(handler.command, 24 * 1024), `Invalid command handler for ${event}.`);
        if (engine === 'claude') {
          check(fields(handler, ['type', 'command', 'args', 'timeout', 'async', 'asyncRewake', 'statusMessage', 'if', 'onFailure', 'shell', 'once']) &&
            (!own(handler, 'args') || Array.isArray(handler.args) && handler.args.every(arg => typeof arg === 'string' && !arg.includes('\0'))) &&
            (!own(handler, 'timeout') || typeof handler.timeout === 'number' && handler.timeout > 0) &&
            ['async', 'asyncRewake', 'once'].every(key => !own(handler, key) || typeof handler[key] === 'boolean') &&
            ['statusMessage', 'if', 'shell'].every(key => !own(handler, key) || text(handler[key], 4096)) &&
            (!own(handler, 'onFailure') || ['continue', 'block'].includes(handler.onFailure)), `Unsupported Claude Hook handler for ${event}.`);
          check(handler.onFailure !== 'block' || !handler.async && !handler.asyncRewake &&
            !['Stop', 'SubagentStop', 'TaskCompleted', 'TeammateIdle'].includes(event), `Claude cannot block on this ${event} Hook failure.`);
        }
        const identity = JSON.stringify([event, group.matcher ?? null, handler.command, handler.args ?? [], handler.if ?? null]);
        check(!identities.has(identity), `Managed Hook has a duplicate ${event} handler.`);
        identities.add(identity);
      }
      const position = engine === 'codex' ? slot : projected.length;
      selected.get(id).push({ event, group: position + 1, matcher: group.matcher, handlers: group.hooks.length });
      projected.push(group);
    }
    if (projected.some(group => group.hooks.length)) hooks[event] = projected;
  }
  for (const [id, slots] of selected) check(slots.length, `Managed Hook ${id} has no matcher group.`);
  return { hooks, retired, rows: [...selected].map(([id, slots]) => ({ id, slots })) };
}

function rejectOverlappingCommands({ hooks, retired }, configurations) {
  for (const [event, groups] of Object.entries(hooks)) {
    const existing = configurations.flatMap(config => config.hooks?.[event] ?? []);
    const signature = row => JSON.stringify([row.command, row.args ?? []]);
    const commands = new Set(existing.flatMap(group => (group.hooks ?? []).filter(row => row.type === 'command').map(signature)));
    check(!(retired.get(event) ?? []).some(row => commands.has(signature(row))),
      `The original managed ${event} command still has a native registration.`);
    check(!groups.some(group => group.hooks.some(row => commands.has(signature(row)))),
      `A managed ${event} command still has a native registration.`);
  }
}

function pluginHooks(directory, engine) {
  const plugin = nativeConfig(path.join(directory, `.${engine}-plugin`, 'plugin.json'));
  const source = plugin.hooks;
  const configurations = [nativeConfig(path.join(directory, 'hooks/hooks.json'))];
  for (const item of source === undefined ? [] : Array.isArray(source) ? source : [source]) {
    if (table(item)) {
      configurations.push({ hooks: item });
      continue;
    }
    const relative = typeof item === 'string' && item.replace(/^\.\//, '');
    check(isRelative(relative), 'An enabled native plugin has an unrecognized Hook source.');
    const file = path.join(directory, relative);
    check(localFile(file, true), 'An enabled native plugin Hook file is missing.');
    configurations.push(nativeConfig(file));
  }
  return configurations;
}

function enabledCodexPluginHooks(root, configurations) {
  const plugins = Object.assign({}, ...configurations.map(config => config.plugins));
  return Object.entries(plugins).filter(([, settings]) => settings?.enabled !== false).flatMap(([id]) => {
    const [, name, marketplace] = /^([^@]+)@([^@]+)$/.exec(id) ?? [];
    check(isRelative(name) && !name.includes('/') && isRelative(marketplace) && !marketplace.includes('/'),
      'An enabled Codex plugin has an unrecognized cache identity.');
    const cache = path.join(root, 'plugins/cache', marketplace, name);
    // Codex 0.180 only loads Hook sources from active installations in this cache.
    // A configured plugin with no materialized installation contributes no sources.
    for (const dir of [path.join(root, 'plugins'), path.join(root, 'plugins/cache'), path.dirname(cache), cache]) {
      const entry = fs.lstatSync(dir, { throwIfNoEntry: false });
      if (!entry) return [];
      check(entry.isDirectory() && fs.realpathSync(dir) === dir, 'An enabled Codex plugin cache cannot be verified.');
    }
    const installs = fs.readdirSync(cache, { withFileTypes: true }).filter(entry => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink()));
    if (!installs.length) return [];
    check(installs.length === 1, 'The active Codex plugin cache version cannot be verified.');
    const install = path.join(cache, installs[0].name);
    check(installs[0].isDirectory() && fs.realpathSync(install) === install, 'An installed Codex plugin cache is redirected.');
    check(localFile(path.join(install, '.codex-plugin/plugin.json'), true), 'An enabled Codex plugin has no verifiable manifest.');
    return pluginHooks(install, 'codex');
  });
}

function codexProjection(command, root, dirs, profile) {
  const user = nativeConfig(path.join(root, 'config.toml'));
  const named = profile ? nativeConfig(path.join(root, `${profile}.config.toml`)) : {};
  if (profile) check(localFile(path.join(root, `${profile}.config.toml`), true), 'The effective Codex profile is missing.');
  const scopes = [...new Set(['/etc/codex', root, ...dirs.map(dir => path.join(dir, '.codex'))])];
  const configurations = [user, named, ...scopes.flatMap(dir => [
    nativeConfig(path.join(dir, 'hooks.json')), ...(dir === root ? [] : [nativeConfig(path.join(dir, 'config.toml'))]),
  ])];
  check(configurations.every(row => row.features?.hooks !== false && row.allow_managed_hooks_only !== true),
    'Native configuration disables Codex session Hooks.');
  const requirements = nativeConfig('/etc/codex/requirements.toml');
  check(requirements.allow_managed_hooks_only !== true && requirements.features?.hooks !== false,
    'Codex requirements disable user Hooks.');
  rejectOverlappingCommands(command, [...configurations, requirements, ...enabledCodexPluginHooks(root, configurations)]);
  const { hooks } = command;
  const args = Object.entries(hooks).flatMap(([event, groups]) => {
    const override = `hooks.${event}=${tomlLiteral(groups)}`;
    check(Buffer.byteLength(override) < 32 * 1024, `Managed ${event} Hook exceeds the native argument budget.`);
    return ['-c', override];
  });
  try {
    verifyNativeHooks([{ file: sessionFlags, data: hooks, optional: true, reviewNativeMatcher: true }],
      { ...user.hooks?.state, ...named.hooks?.state });
  } catch (error) {
    if (error.code !== 'NATIVE_HOOK_REVIEW_REQUIRED') throw error;
    return { args, review: error.review };
  }
  return { args };
}

function claudeProjection(command, root, dirs, ambient) {
  const managedDir = '/etc/claude-code/managed-settings.d';
  const dropIns = fs.lstatSync(managedDir, { throwIfNoEntry: false });
  check(!dropIns || dropIns.isDirectory() && fs.realpathSync(managedDir) === managedDir, 'Claude managed settings are redirected.');
  const fragments = dropIns ? fs.readdirSync(managedDir).filter(name => name.endsWith('.json')).sort() : [];
  check(fragments.length <= 64, 'Claude managed settings exceed the verification limit.');
  const configurations = [path.join(root, 'settings.json'), '/etc/claude-code/managed-settings.json',
    ...dirs.flatMap(dir => ['settings.json', 'settings.local.json'].map(file => path.join(dir, '.claude', file))),
    ...fragments.map(name => path.join(managedDir, name))].map(nativeConfig);
  check(configurations.every(config => !config.disableAllHooks && !config.allowManagedHooksOnly),
    'Native Claude settings disable session Hooks.');
  const enabled = Object.assign({}, ...configurations.map(config => config.enabledPlugins));
  const registry = nativeConfig(path.join(root, 'plugins/installed_plugins.json'));
  const pluginSources = [...Object.entries(enabled).filter(([, active]) => active === true).flatMap(([id]) => {
    const installs = registry.plugins?.[id];
    check(Array.isArray(installs) && installs.length > 0, 'An enabled Claude plugin has no verifiable installation.');
    return installs.map(install => {
      const directory = install.installPath;
      check(typeof directory === 'string' && directory.startsWith(path.join(root, 'plugins/cache') + path.sep) &&
        fs.realpathSync(directory) === directory, 'An enabled Claude plugin is outside its verified cache.');
      return directory;
    });
  }), ...(ambient.CLAUDE_CODE_PLUGIN_DIRS ?? '').split(path.delimiter).filter(Boolean)];
  const pluginConfigurations = [...new Set(pluginSources)].flatMap(directory => {
    check(path.isAbsolute(directory) && fs.realpathSync(directory) === directory, 'A Claude plugin directory cannot be verified.');
    return pluginHooks(directory, 'claude');
  });
  rejectOverlappingCommands(command, [...configurations, ...pluginConfigurations]);
  return { settings: command.hooks };
}

function piUserDiscoveryPath(entry, directory, assets, nativeLinks) {
  const link = fs.lstatSync(entry, { throwIfNoEntry: false });
  if (!link?.isSymbolicLink()) return entry;
  check(link.uid === 0 || link.uid === process.getuid(), 'An untrusted owner controls a Pi native discovery link.');
  assets.trustDirectory(path.dirname(entry));
  const target = path.resolve(path.dirname(entry), fs.readlinkSync(entry));
  const stat = fs.lstatSync(target, { throwIfNoEntry: false });
  check((directory ? stat?.isDirectory() : stat?.isFile()) && fs.realpathSync(entry) === target,
    'A Pi native discovery link must point directly to an existing canonical source.');
  if (directory) assets.trustDirectory(target);
  else assets.trust(target);
  nativeLinks.push([entry, target, link.ino, link.ctimeMs, stat.dev, stat.ino, stat.ctimeMs]);
  return target;
}

function piProjection(manifest, ids, files, root, dirs, argv, workspace, home, assets) {
  check(table(manifest.extensions), 'The managed Pi extension manifest is missing.');
  const scopes = [...new Set([root, ...dirs.map(dir => path.join(dir, '.pi'))])];
  const nativeLinks = [];
  const userExtensions = path.join(root, 'extensions');
  // Pi follows these user discovery aliases. Keep project and managed asset rules separate.
  const resolvedUserExtensions = piUserDiscoveryPath(userExtensions, true, assets, nativeLinks);
  const redirectedDirectory = resolvedUserExtensions !== userExtensions;
  const trustLinkedEntry = (entry, stat) => {
    if (!stat || !redirectedDirectory || !entry.startsWith(resolvedUserExtensions + path.sep)) return;
    check(fs.realpathSync(entry) === entry, 'Pi native extension discovery includes a redirected entry.');
    if (stat.isDirectory()) assets.trustDirectory(entry);
    else assets.trust(entry);
  };
  const nativeEntries = [...argv.map(file => path.resolve(workspace, file))];
  for (const scope of scopes) {
    const settings = path.join(scope, 'settings.json');
    const source = scope === root ? piUserDiscoveryPath(settings, false, assets, nativeLinks) : settings;
    const config = readNativeConfig(source, '.json');
    check(!config.packages?.length, 'Pi package extension sources need an independent discovery check before migration.');
    check(!own(config, 'extensions') || Array.isArray(config.extensions) && config.extensions.every(entry => typeof entry === 'string'),
      'Pi extension paths are not in the supported settings format.');
    nativeEntries.push(...(config.extensions ?? []).filter(entry => !/^[+-]?builtin:/.test(entry))
      .map(entry => path.resolve(scope, entry.replace(/^[+-]/, '').replace(/^~\//, `${home}/`))));
    const directory = scope === root ? resolvedUserExtensions : path.join(scope, 'extensions');
    const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (!stat) continue;
    check(stat.isDirectory() && fs.realpathSync(directory) === directory, 'Pi extension discovery is redirected and cannot be verified.');
    const entries = fs.readdirSync(directory);
    check(entries.length <= 256, 'Pi extension discovery exceeds the verification limit.');
    nativeEntries.push(...entries.map(file => path.join(directory, file)));
  }
  const extensions = [], rows = [];
  const existing = nativeEntries.flatMap(nativeEntry => {
    const entry = redirectedDirectory && (nativeEntry === userExtensions || nativeEntry.startsWith(userExtensions + path.sep))
      ? path.join(resolvedUserExtensions, path.relative(userExtensions, nativeEntry)) : nativeEntry;
    const stat = fs.lstatSync(entry, { throwIfNoEntry: false });
    if (!stat) return [];
    check(!stat.isSymbolicLink(), 'Pi native extension discovery includes a redirected entry.');
    trustLinkedEntry(entry, stat);
    if (!stat.isDirectory()) return [entry];
    const packageFile = path.join(entry, 'package.json');
    trustLinkedEntry(packageFile, fs.lstatSync(packageFile, { throwIfNoEntry: false }));
    const definition = nativeConfig(packageFile).pi?.extensions;
    check(definition === undefined || Array.isArray(definition) && definition.every(name => typeof name === 'string' &&
      isRelative(name.replace(/^\.\//, ''))), 'Pi package extension paths cannot be verified.');
    return [entry, ...(definition ?? ['index.ts', 'index.js']).map(name => path.join(entry, name))];
  });
  for (const id of ids) {
    const extension = own(manifest.extensions, id) && manifest.extensions[id];
    check(fields(extension, ['entry', 'events']) && files.has(extension.entry) && /\.(?:ts|js|mjs)$/.test(extension.entry) &&
      Array.isArray(extension.events) && extension.events.length > 0 && extension.events.every(event => /^[a-z][a-z_]{0,63}$/.test(event)),
    `Pi extension ${id} does not name a reviewed entry and its declared events.`);
    const file = files.get(extension.entry);
    check(!extensions.includes(file) && !existing.some(entry => {
      const stat = fs.lstatSync(entry, { throwIfNoEntry: false });
      if (!stat) return false;
      check(!stat.isSymbolicLink(), 'Pi native extension discovery includes a redirected entry.');
      trustLinkedEntry(entry, stat);
      return entry === file || file.startsWith(`${entry}${path.sep}`) ||
        stat.isFile() && /\.(?:ts|js|mjs)$/.test(entry) && localFile(entry) && sha256(fs.readFileSync(entry)) === manifest.files[extension.entry];
    }), `Pi extension ${id} is already reachable through native discovery.`);
    extensions.push(file);
    rows.push({ id, events: extension.events });
  }
  return { extensions, rows, nativeLinks };
}

export function prepareManagedHooks(ids, { context, device, ambient, argv = [], assets, version }) {
  if (!ids?.length) return;
  const { engine, workspace } = context;
  const view = { engine, status: 'blocked', rows: ids.map(id => ({ id })) };
  try {
    check(process.platform === 'linux' && device.platform === 'linux', 'Managed Hook projection is verified only on Linux.');
    view.engineVersion = version();
    if (engine === 'pi') {
      view.compatibleVersionRange = piNativeVersionRange;
      check(isCompatiblePiVersion(view.engineVersion), `Managed pi Hooks require stable native Pi ${piNativeVersionRange}.`);
    } else {
      check(view.engineVersion === hookVersions[engine], `Managed ${engine} Hooks require verified native version ${hookVersions[engine]}.`);
    }
    const base = assets.sourceRoot('managed-hooks') ?? assets.sourceRoot('hooks');
    check(base, 'Managed Hooks require a device hooks asset root.');
    const name = `managed/${engine}.json`;
    assets.trust(path.join(base, name));
    const bytes = assets.readAsset(base, name);
    view.manifestSha256 = sha256(bytes);
    const manifest = parseConfigJson(bytes.toString('utf8'), 'managed Hook manifest');
    check(fields(manifest, ['version', 'files', 'nativeFiles', 'assetLinks', 'executables', 'absentFiles', engine === 'pi' ? 'extensions' : 'groups']) && manifest.version === 1,
      'Invalid managed Hook manifest version or fields.');
    const roots = { codex: ambient.CODEX_HOME || path.join(ambient.HOME, '.codex'),
      claude: ambient.CLAUDE_CONFIG_DIR || path.join(ambient.HOME, '.claude'), pi: ambient.PI_CODING_AGENT_DIR || path.join(ambient.HOME, '.pi/agent') };
    const root = roots[engine];
    const rootState = fs.lstatSync(root, { throwIfNoEntry: false });
    check(path.isAbsolute(root) && path.resolve(root) === root && (!rootState || rootState.isDirectory() && fs.realpathSync(root) === root),
      'The effective engine Hook root is not a canonical local path.');
    const options = knownNativeOptions(argv, engine, workspace);
    const assetsRoot = assets.sourceRoot('hook-assets') ?? base;
    const command = engine === 'pi' ? undefined : commandGroups(manifest, engine, ids);
    const projection = () => {
      const files = packageFiles(manifest, ids, assetsRoot, root, assets);
      const dirs = nativeDirs(workspace);
      if (engine === 'codex') return codexProjection(command, root, dirs, options.profile ?? context.entryProfile);
      if (engine === 'claude') return claudeProjection(command, root, dirs, ambient);
      return piProjection(manifest, ids, files, root, dirs, options.extensions, workspace, ambient.HOME, assets);
    };
    const native = projection();
    view.rows = command?.rows ?? native.rows;
    if (native.review) {
      view.status = 'native-review-required';
      view.nativeReview = native.review;
      return { view, error: 'Managed Codex Hooks require approval at the native session slots.', reviewArgs: native.args };
    }
    if (engine !== 'codex' && device.hookApprovals?.[engine] !== view.manifestSha256) {
      view.status = 'device-review-required';
      return { view, error: `Managed ${engine} Hook manifest requires device approval.` };
    }
    view.status = 'ready';
    const verify = () => {
      try {
        check(sha256(assets.readAsset(base, name)) === view.manifestSha256, 'Managed Hook approval or source changed since preflight.');
        const current = projection();
        check(!current.review, 'Managed Hook approval or source changed since preflight.');
        if (engine === 'pi') check(JSON.stringify(current.nativeLinks) === JSON.stringify(native.nativeLinks),
          'Pi native discovery links changed since preflight.');
      } catch (error) {
        if (error instanceof AcmError) throw error;
        throw new AcmError('MANAGED_HOOKS', 'Unable to recheck the required Hook sources before spawning the engine.');
      }
    };
    return { view, args: native.args, settings: native.settings, extensions: native.extensions, verify };
  } catch (error) {
    return { view, error: error instanceof AcmError ? error.message : 'A managed Hook source or native setting is missing or unreadable.' };
  }
}
