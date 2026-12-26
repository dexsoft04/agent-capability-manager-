import fs from 'node:fs';
import path from 'node:path';
import { TextDecoder } from 'node:util';
import { AcmError, isLocalPath, parseUserToml } from './config.mjs';
import { boundKinds, bytesOf, documentKinds, fail, isBoundAsset, maxBytes, maxFiles, physicalDirectory, readTomlFile,
  packageDefinition, safeMember, stat, validatePayload } from './portable-files.mjs';

export function contains(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

const localStateComponent = /^(?:private|\.codex(?:[-_.].*)?|\.claude(?:[-_.].*)?|\.pi|\.dsh|\.gemini|\.cursor|\.kiro|\.ssh|\.aws|\.gnupg|\.config|\.git|\.agents)$/i;
const table = value => value && typeof value === 'object' && !Array.isArray(value);
const only = (object, keys) => table(object) && Object.keys(object).every(key => keys.includes(key));
const decoder = new TextDecoder('utf-8', { fatal: true });

export function loadLocations(file, dir) {
  if (!file) return { roots: {}, sources: {} };
  const locationFile = path.resolve(file);
  fail(path.extname(locationFile) === '.toml', 'Asset locations must use a dedicated TOML file.', 'PORTABLE_LOCATION');
  const row = readTomlFile(locationFile);
  fail(row, 'Local locations TOML does not exist.', 'PORTABLE_LOCATION');
  const data = parseUserToml(bytesOf(row), 'Asset locations');
  fail(only(data, ['roots', 'sources']), 'Asset locations accept [roots] and [sources].', 'PORTABLE_LOCATION');
  const result = {};
  const protectedRoots = [dir.agents, dir.control, dir.state, path.join(dir.home, '.local', 'share', 'acm'), ...dir.native];
  for (const group of ['roots', 'sources']) {
    const values = data[group] ?? {};
    fail(only(values, group === 'sources' ? [...boundKinds, 'skills'] : boundKinds),
      'Unknown portable asset location type.', 'PORTABLE_LOCATION');
    const locations = Object.fromEntries(Object.entries(values).map(([kind, value]) => {
      fail(isLocalPath(value, process.platform), 'Asset locations must be absolute local directories.', 'PORTABLE_LOCATION');
      const root = path.resolve(value);
      fail(!root.split(/[\\/]/).some(part => localStateComponent.test(part)) && !contains(root, dir.home) &&
        protectedRoots.every(protectedRoot => !contains(root, protectedRoot) && !contains(protectedRoot, root)),
      'An asset location overlaps a native, private or ACM state directory.', 'PORTABLE_LOCATION');
      physicalDirectory(root);
      if (process.platform !== 'win32') {
        let existing = root;
        while (!stat(existing)) existing = path.dirname(existing);
        fail(stat(existing).uid === process.getuid(), 'Asset location must be under an operator-owned directory.', 'PORTABLE_LOCATION');
      }
      return [kind, root];
    }));
    const paths = Object.values(locations);
    fail(paths.every((root, index) => paths.every((other, j) => j === index || !contains(other, root))),
      'Use disjoint asset locations for different types.', 'PORTABLE_LOCATION');
    result[group] = locations;
  }
  fail(Object.values(result.roots).every(root => Object.values(result.sources)
    .every(source => !contains(root, source) && !contains(source, root))),
  'Use separate source and destination locations.', 'PORTABLE_LOCATION');
  return result;
}

export function entrypoint({ kind, name }) {
  switch (kind) {
    case 'skills': return { kind: 'skill', name };
    case 'rules':
    case 'instructions': return { kind, name };
    case 'workflows': return { kind, name: name + '/WORKFLOW.md' };
    case 'mcp': return { kind, name: name + '.mcp.toml' };
    case 'subagents': return { kind, name: name + '.toml' };
    case 'hooks': return { kind, name };
    default: return null;
  }
}

export const assetKey = ({ kind, name }) => kind + '/' + name;

export function boundedReader(read) {
  const snapshots = new Map();
  let bytes = 0, files = 0;
  return resource => {
    const key = assetKey(resource);
    if (snapshots.has(key)) return snapshots.get(key);
    fail(snapshots.size < maxFiles, 'Too many asset locations in one operation.', 'ASSET_DEPENDENCY');
    const result = read(resource);
    for (const row of Object.values(result.files ?? {})) {
      bytes += bytesOf(row).length;
      fail(++files <= maxFiles && bytes <= maxBytes, 'Asset snapshots exceed the file or byte limit.', 'ASSET_DEPENDENCY');
    }
    snapshots.set(key, result);
    return result;
  };
}

function localLinks(body, kind, file) {
  const links = new Set();
  const targets = [
    ...body.matchAll(/\]\(\s*<?([^\s<>()]+)>?(?:\s+["'][^"']*["'])?\s*\)/g),
    ...body.matchAll(/^ {0,3}\[[^\]\n]+\]:[ \t]+<?([^\s<>]+)>?/gm),
  ];
  for (const [, target] of targets) {
    if (target.startsWith('#') || /^(?:https?:\/\/|mailto:)/i.test(target)) continue;
    const relative = target.split(/[?#]/, 1)[0];
    const name = path.posix.normalize(path.posix.join(path.posix.dirname(file), relative));
    fail(relative && !relative.startsWith('/') && isBoundAsset(kind, name) &&
      (kind !== 'workflows' || name.split('/')[0] === file.split('/')[0]),
      'Markdown contains a local dependency outside its portable document location.', 'ASSET_DEPENDENCY');
    links.add(name);
  }
  return [...links];
}

const plainExecutable = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;
const envName = /^[A-Za-z_][A-Za-z0-9_]*$/;
const toolName = /^[A-Za-z0-9_-]{1,128}$/;
const allNames = (value, pattern) => Array.isArray(value) && value.length <= 256 && value.every(item => typeof item === 'string' && pattern.test(item));
const roleText = value => typeof value === 'string' && value.trim() && !value.includes('\0');

function mcpDependency(body, name) {
  const id = name.slice(0, -'.mcp.toml'.length);
  const document = parseUserToml(body, 'MCP definition');
  const fields = ['command', 'args', 'env_vars', 'enabled_tools', 'disabled_tools', 'startup_timeout_sec', 'tool_timeout_sec', 'url'];
  fail(only(document, ['mcp_servers']) && only(document.mcp_servers, [id]) && only(document.mcp_servers[id], fields),
    'Expected a single named MCP definition with portable fields and no inline environment.', 'ASSET_DEFINITION');
  const server = document.mcp_servers[id];
  fail(['startup_timeout_sec', 'tool_timeout_sec'].every(key => server[key] === undefined ||
    Number.isFinite(server[key]) && server[key] > 0), 'Invalid MCP timeouts.', 'ASSET_DEFINITION');
  fail(['enabled_tools', 'disabled_tools'].every(key => server[key] === undefined || allNames(server[key], toolName)),
    'Invalid MCP tool filter.', 'ASSET_DEFINITION');
  if (server.url !== undefined) {
    let url;
    try { url = new URL(server.url); } catch { /* Denied below. */ }
    fail(typeof server.url === 'string' && /^https:\/\//.test(server.url) && !/[\\\s]/.test(server.url) &&
      url?.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash &&
      ['command', 'args', 'env_vars'].every(key => server[key] === undefined),
    'MCP HTTPS definitions require a URL without credentials, query or fragment.', 'ASSET_DEFINITION');
    return {};
  }
  fail(typeof server.command === 'string' && plainExecutable.test(server.command) &&
    (server.args === undefined || Array.isArray(server.args) && server.args.length === 0) &&
    (server.env_vars === undefined || allNames(server.env_vars, envName)),
  'Portable stdio requires a bare executable, no arguments and environment variable names only.', 'ASSET_DEFINITION');
  return { executable: server.command };
}

export function inspectBoundAsset(kind, name, files) {
  fail(isBoundAsset(kind, name) && files && Object.keys(files).length === 1 && files[''] && !files[''].executable,
    'Invalid portable asset file.', 'ASSET_DEFINITION');
  const row = files[''];
  validatePayload(row);
  const raw = bytesOf(row);
  fail(raw.length <= 512 * 1024, 'Portable document or definition exceeds its limit.', 'ASSET_DEFINITION');
  let body;
  try { body = decoder.decode(raw); } catch { fail(false, 'Portable documents and definitions must be UTF-8.', 'ASSET_DEFINITION'); }
  fail(body.trim() && !body.includes('\0'), 'Empty or invalid portable document.', 'ASSET_DEFINITION');
  if (documentKinds.includes(kind)) return { links: localLinks(body, kind, name) };
  if (kind === 'mcp') return mcpDependency(raw, name);
  const role = parseUserToml(raw, 'Role definition');
  const required = ['name', 'description', 'developer_instructions'];
  const optional = ['model', 'model_reasoning_effort', 'sandbox_mode'];
  fail(only(role, [...required, ...optional]) && required.every(key => roleText(role[key])) &&
    optional.every(key => role[key] === undefined || roleText(role[key])) && role.name === name.slice(0, -5) &&
    (role.sandbox_mode === undefined || ['read-only', 'workspace-write'].includes(role.sandbox_mode)),
  'Expected a standalone matching role TOML without unrestricted sandbox or external configuration.', 'ASSET_DEFINITION');
  return {};
}

export function hasExecutable(name, ambient = process.env, workspace = process.cwd()) {
  const suffixes = process.platform === 'win32' ? ['', '.exe', '.com', '.cmd', '.bat'] : [''];
  const searchPath = ambient.PATH ?? ambient.Path ?? '';
  const explicit = /[\\/]/.test(name) || path.isAbsolute(name);
  const candidates = explicit ? [path.resolve(workspace, name)] : searchPath.split(path.delimiter)
    .filter(folder => isLocalPath(folder, process.platform)).map(folder => path.join(folder, name));
  return candidates.some(candidate =>
    suffixes.some(suffix => {
      try {
        const file = candidate + suffix;
        if (!fs.statSync(file).isFile()) return false;
        fs.accessSync(file, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
        return true;
      } catch { return false; }
    }));
}

// Walk from a declared entrypoint. The caller supplies a snapshot reader so
// local, exported, and prospective imported content use the same closure.
export function resolveAsset(reference, read, { checkExecutable = false } = {}) {
  const entry = entrypoint(reference);
  const resources = new Map(), visited = new Set(), missing = [];
  let bytes = 0, files = 0;
  function issue(reason, file, detail) {
    missing.push({ ...reference, reason, ...(file && { file }), ...(detail && { detail }) });
  }
  function walk(resource) {
    const key = assetKey(resource);
    if (visited.has(key)) return;
    visited.add(key);
    fail(visited.size <= maxFiles, 'Asset dependency closure exceeds its limit.', 'ASSET_DEPENDENCY');
    const choice = read(resource);
    if (!choice.files) { issue(choice.unsafe ?? 'missing', resource.name !== reference.name && resource.kind !== 'skill' ? resource.name : null, choice.detail); return; }
    resources.set(key, { ...resource, files: choice.files });
    for (const row of Object.values(choice.files)) {
      bytes += bytesOf(row).length;
      fail(++files <= maxFiles && bytes <= maxBytes, 'Asset dependency closure exceeds its byte or file limit.', 'ASSET_DEPENDENCY');
    }
    if (packageDefinition(resource.kind)) return;
    let definition;
    try { definition = inspectBoundAsset(resource.kind, resource.name, choice.files); }
    catch (error) {
      if (!(error instanceof AcmError)) throw error;
      issue(error.code === 'ASSET_DEPENDENCY' ? 'nonportable-dependency' : 'invalid-definition', resource.name, error.message);
      return;
    }
    for (const name of definition.links ?? []) walk({ kind: resource.kind, name });
    if (checkExecutable && definition.executable && !hasExecutable(definition.executable)) {
      issue('missing-mcp-executable', resource.name, definition.executable);
    }
  }
  if (entry && (entry.kind === 'skill' || safeMember(entry.name))) walk(entry);
  else issue(entry ? 'invalid-portable-path' : 'unsupported-portable-type');
  return { resources, missing };
}
