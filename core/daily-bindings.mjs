import fs from 'node:fs';
import path from 'node:path';
import { AcmError, own, parseConfigJson, parseUserToml, requireThat } from './config.mjs';
import { hash, requireExecutableOutsideWorkspace } from './plan.mjs';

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
  const files = new Map();
  const inspect = (file) => {
    const st = fs.lstatSync(file, { throwIfNoEntry: false });
    if (st) check(!st.isSymbolicLink() && fs.realpathSync(file) === file, 'Native binding source is a symbolic link or alias.');
    const stamp = st && [st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs];
    if (files.has(file)) check(JSON.stringify(stamp) === JSON.stringify(files.get(file)), 'Native binding source changed.');
    else files.set(file, stamp);
    return st;
  };
  return { inspect, verify: () => { for (const file of files.keys()) inspect(file); } };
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

function claudeSettings(snapshot, root, workspace, ambient) {
  check(!ambient.CLAUDE_CONFIG_DIR, 'Claude config-directory override has no verified discovery contract.');
  snapshot.inspect(root);
  check(!snapshot.inspect('/etc/claude-code'), 'Claude managed settings may change MCP or Hook discovery.');
  check(!ancestorPaths(workspace, '.git').some(file => snapshot.inspect(file)?.isFile()),
    'Claude linked worktree may introduce independent native sources.');
  return [path.join(root, 'settings.json'), ...ancestorPaths(workspace, '.claude/settings.json'),
    ...ancestorPaths(workspace, '.claude/settings.local.json')].map(file => readShape(snapshot, file));
}

function claudeSources(snapshot, root, home, workspace, ambient, settings) {
  const localServers = ancestorPaths(workspace, '.mcp.json').flatMap(file => Object.keys(readShape(snapshot, file).mcpServers ?? {}));
  const names = { project: localServers };
  // Connector or plugin discovery is owned by Claude. Exclude additive ACM in these
  // sessions without opening the mixed account/MCP state file.
  if (ambient.ENABLE_CLAUDEAI_MCP_SERVERS !== 'false') {
    return { opaque: 'The native Claude connector catalog is not verified for this MCP ID.', names };
  }
  const plugins = path.join(root, 'plugins');
  if (ambient.CLAUDE_CODE_PLUGIN_DIRS || (snapshot.inspect(plugins) && fs.readdirSync(plugins).length > 0) ||
      settings.some(config => exists(config.enabledPlugins) || config.allowedMcpServers !== undefined || config.deniedMcpServers !== undefined)) {
    return { opaque: 'The native Claude plugin or MCP policy catalog is not verified for this MCP ID.', names };
  }
  const state = readShape(snapshot, path.join(home, '.claude.json'));
  const projectServers = ancestorPaths(workspace, '.').flatMap(dir => Object.keys(state.projects?.[dir]?.mcpServers ?? {}));
  return { names: { ...names, 'project-local': projectServers, user: Object.keys(state.mcpServers ?? {}) } };
}

export function dailyBindings(assembly, device, { engine, workspace }, { root, home, ambient, versions, installedVersion, assets }) {
  const requested = { mcp: assembly.mcp, hooks: assembly.hooks.selection ?? [] };
  const snapshot = nativeSnapshot();
  const problems = [], servers = [];
  let mapped, source, native, hookSettings;
  const contract = () => {
    if (mapped) return mapped;
    const base = assets.sourceRoot('session-bindings');
    check(base, 'No device session binding directory.');
    const file = path.join(base, `${device.platform}-${engine}.toml`);
    check(snapshot.inspect(file), 'No binding for this platform and engine.');
    assets.trust(file);
    const data = parseUserToml(boundedFile(file, 64 * 1024), 'native session binding');
    check(data.version === 1 && versions.includes(data.engine_version) &&
      (installedVersion === undefined || installedVersion === data.engine_version) && Object.keys(data).every(k =>
      ['version', 'engine_version', 'mcp', 'hooks'].includes(k)) && ['mcp', 'hooks'].every(k => !own(data, k) || object(data[k])),
      'Binding version does not match the verified native engine.');
    return mapped = data;
  };
  const hookSources = () => hookSettings ??= claudeSettings(snapshot, root, workspace, ambient);
  const sources = () => native ??= engine === 'pi' ? piSources(snapshot, root, workspace)
    : claudeSources(snapshot, root, home, workspace, ambient, hookSources());
  const definitions = () => {
    if (source) return source;
    const base = assets.sourceRoot('mcp');
    check(base, 'No trusted MCP definition root.');
    const file = path.join(base, 'config.toml');
    check(snapshot.inspect(file), 'Trusted MCP definition file is missing.');
    assets.trust(file);
    const bytes = boundedFile(file, 64 * 1024);
    // Disallow other transport fields before decoding their values. This root is for operator-reviewed command declarations.
    check(bytes.toString('utf8').split(/\r?\n/).every(line => /^[ \t]*(?:#.*)?$/.test(line) ||
      /^[ \t]*\[mcp_servers\.(?:[A-Za-z0-9_-]+|"[A-Za-z0-9_-]+")\][ \t]*(?:#.*)?$/.test(line) ||
      /^[ \t]*command[ \t]*=[ \t]*"(?:[^"\\]|\\.)*"[ \t]*(?:#.*)?$/.test(line)),
    'First-use registration requires a command-only stdio definition file.');
    const data = parseUserToml(bytes, 'native MCP definitions');
    check(object(data.mcp_servers), 'Trusted MCP definition table is missing.');
    return source = data.mcp_servers;
  };
  function resolveMcp(id, target, bindings) {
    const aliases = Object.keys(bindings).filter(name => nameKey(name) === nameKey(id));
    check(aliases.length === 1, 'MCP binding name is ambiguous.');
    check(object(target) && Object.keys(target).every(key => ['command_sha256', 'exposure'].includes(key)) && digest(target.command_sha256) &&
      (target.exposure === undefined || engine === 'pi' && ['deferred', 'direct', 'codemode'].includes(target.exposure)), 'Invalid native MCP target binding.');
    const actual = sources();
    const nativeScopes = Object.keys(actual.names).filter(scope => actual.names[scope].some(name => nameKey(name) === nameKey(id)));
    if (nativeScopes.length) return { status: 'native-conflict-kept', nativeScopes, reason: 'An independent native MCP declaration has priority.' };
    check(!actual.dynamic, 'Pi native extensions may own this MCP ID.');
    check(!actual.opaque, actual.opaque);
    const definitionsById = definitions();
    const server = own(definitionsById, id) && definitionsById[id];
    check(object(server) && Object.keys(server).length === 1 && typeof server.command === 'string' && path.isAbsolute(server.command),
      'First-use registration requires an absolute stdio command with device-owned defaults.');
    requireExecutableOutsideWorkspace(device, server.command);
    assets.trust(server.command);
    check(snapshot.inspect(server.command)?.isFile(), 'MCP command is not a verified regular file.');
    fs.accessSync(server.command, fs.constants.X_OK);
    const bytes = boundedFile(server.command, 16 * 1024 * 1024);
    check(hash(bytes) === target.command_sha256, 'MCP command content differs from the reviewed native target.');
    check(!servers.some(row => row.command === server.command), 'Another selected MCP binding uses the same command.');
    servers.push({ id, command: server.command, ...(engine === 'pi' && { exposure: target.exposure ?? 'deferred' }) });
    return { status: 'session-mcp-configured' };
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
      // Pi owns extension loading and project trust. Reject resource overrides that make the match ambiguous.
      for (const settings of [path.join(root, 'settings.json'), ...ancestorPaths(workspace, '.pi/settings.json')]) {
        const config = readShape(snapshot, settings);
        check(!exists(config.extensions) && !exists(config.packages), 'Pi extension resource rules prevent an exact native Hook match.');
      }
    } else {
      check(Object.keys(target).every(key => ['event', 'group', 'handler', 'sha256'].includes(key)) &&
        typeof target.event === 'string' && /^[A-Z][A-Za-z]+$/.test(target.event) &&
        [target.group, target.handler].every(n => Number.isInteger(n) && n >= 0), 'Claude Hook binding requires the native event, group and handler index.');
      const file = path.join(root, 'settings.json');
      const settings = hookSources();
      check(!settings.some(layer => own(layer, 'disableAllHooks') && layer.disableAllHooks !== false), 'Claude settings can disable this native Hook.');
      check(snapshot.inspect(file)?.isFile() && hash(boundedFile(file, 512 * 1024)) === target.sha256, 'Claude native Hook source is missing or differs.');
      assets.trust(file);
      const row = settings[0].hooks?.[target.event]?.[target.group]?.hooks?.[target.handler];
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
      if (row.required && !['session-mcp-configured', 'native-hook-matched'].includes(result.status)) {
        problems.push(`${device.platform}/${engine}@${installedVersion ?? versions.join('/')} required ${kind} ${row.id}: ${result.reason}`);
      }
      return { ...row, ...result };
    });
  }
  return { ...results, problems, servers, verify: snapshot.verify };
}
