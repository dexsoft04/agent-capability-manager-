import fs from 'node:fs';
import path from 'node:path';
import { AcmError, own, parseUserToml, requireThat } from './config.mjs';
import { claudeDiscovery, claudeHasOption, verifiedClaudeDiscoveryVersion } from './claude-discovery.mjs';

export const claudeSessionPlugin = 'acm-session';
const readTools = ['Read', 'Glob', 'Grep'];
const roleName = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const check = (condition, reason) => requireThat(condition, reason, 'CLAUDE_AGENTS');
const excludedNames = new Set(['claude', 'explore', 'general-purpose', 'plan', 'statusline-setup']);

function libraryAgents(assets, snapshot, boundedFile, requested) {
  const root = assets.sourceRoot('subagents');
  check(root, 'No trusted subagent library is configured.');
  const entries = fs.readdirSync(root).filter(name => name.endsWith('.toml') && !name.startsWith('.'));
  check(entries.length <= 128, 'The subagent library exceeds the discovery budget.');
  const roles = new Map();
  for (const name of entries) {
    const file = path.join(root, name);
    check(snapshot.inspect(file)?.isFile(), 'Subagent library entries must be verified regular files.');
    assets.trust(file);
    const data = parseUserToml(boundedFile(file, 64 * 1024), 'ACM subagent definition');
    const key = typeof data.name === 'string' && data.name.toLowerCase();
    if (!requested.has(key)) continue;
    check(!roles.has(key), 'The subagent library contains a matching name more than once.');
    roles.set(key, { file, data });
  }
  return roles;
}

function nativeName(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const st = fs.fstatSync(fd);
    check(st.isFile() && st.nlink === 1, 'Claude agent frontmatter is not in an independent regular file.');
    // Inspect only a bounded prefix and retain just the native name.
    const bytes = Buffer.alloc(Math.min(st.size, 16 * 1024));
    const read = fs.readSync(fd, bytes);
    const start = /^(?:\xEF\xBB\xBF)?---[ \t]*\r?\n/.exec(bytes.toString('latin1', 0, Math.min(read, 128)));
    if (!start) return;
    const delimiter = /(?:^|\n)---[ \t]*\r?(?:\n|$)/.exec(bytes.toString('latin1', start[0].length, read));
    check(delimiter, 'Claude agent frontmatter exceeds the supported prefix.');
    const header = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(start[0].length, start[0].length + delimiter.index));
    let name;
    for (const line of header.split(/\r?\n/)) {
      if (/^[ \t]*(?:#|$)/.test(line) || /^[ \t]+/.test(line)) continue;
      // Complex YAML with ambiguous keys or names stays under native discovery.
      const row = /^(?:"([\w-]+)"|'([\w-]+)'|([\w-]+))[ \t]*:(.*)$/.exec(line);
      check(row, 'Claude agent frontmatter has unverified key syntax.');
      if ((row[1] ?? row[2] ?? row[3]) !== 'name') continue;
      const value = /^[ \t]*(?:"([\w-]+)"|'([\w-]+)'|([\w-]+))[ \t]*(?:#.*)?$/.exec(row[4]);
      check(!name && value && roleName.test(value[1] ?? value[2] ?? value[3]), 'Claude agent name has unverified syntax.');
      name = value[1] ?? value[2] ?? value[3];
    }
    return name;
  } finally { fs.closeSync(fd); }
}

function nativeAgents(snapshot, boundedFile, readShape, root, workspace, ambient, argv, selected) {
  check(!claudeHasOption(argv, ['--agents', '--agent', '--settings', '--setting-sources', '--bare',
    '--plugin-dir', '--plugin-url', '--safe-mode']),
  'Caller options own Claude agent definitions or discovery.');
  check(!own(ambient, 'CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS'), 'Claude agent-team behavior is outside the verified role contract.');
  const { configDirs, settings } = claudeDiscovery(snapshot, boundedFile, root, workspace, ambient, argv);
  for (const file of settings) {
    const shape = readShape(snapshot, file);
    check(!own(shape, 'agent') && !own(shape, 'agents') && !own(shape.env, 'CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS'),
      'Claude settings select agents or enable a separate agent runtime.');
  }
  const directories = new Map(configDirs.map(dir => [path.join(dir, '.claude/agents'), 'project']));
  directories.set(path.join(root, 'agents'), 'user');
  const matches = new Map();
  let remaining = 512;
  for (const [folder, scope] of directories) {
    const pending = [folder];
    while (pending.length) {
      const dir = pending.pop();
      const st = snapshot.inspect(dir);
      if (!st) continue;
      check(st.isDirectory(), 'Claude native agent discovery root is not a directory.');
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        check(--remaining >= 0, 'Claude native agent discovery exceeds the inspection budget.');
        if (entry.name.startsWith('.')) continue;
        check(!entry.isSymbolicLink(), 'Claude native agent discovery contains a redirected entry.');
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) pending.push(file);
        if (!entry.isDirectory() && entry.name.endsWith('.md')) {
          snapshot.inspect(file);
          const id = nativeName(file)?.toLowerCase();
          if (selected.has(id)) matches.set(id, [...(matches.get(id) ?? []), { scope, file }]);
        }
      }
    }
  }
  return matches;
}

function projectReviewRole(data) {
  check(data.sandbox_mode === 'read-only', data.sandbox_mode === 'workspace-write'
    ? 'Claude CLI has no per-role workspace-write boundary independent of the parent permissions.'
    : 'The declared role sandbox has no verified Claude mapping.');
  check(Object.keys(data).every(key => ['name', 'description', 'developer_instructions',
    'sandbox_mode', 'model', 'model_reasoning_effort'].includes(key)),
  'Role definition contains fields with no verified Claude mapping.');
  check(typeof data.description === 'string' && data.description.trim() && Buffer.byteLength(data.description) <= 2048 &&
    typeof data.developer_instructions === 'string' && data.developer_instructions.trim() &&
    Buffer.byteLength(data.developer_instructions) <= 8192 && !/\0/.test(data.description + data.developer_instructions),
  'Role description or instructions are missing or out of bounds.');
  const effort = data.model_reasoning_effort;
  check(effort === undefined || ['low', 'medium', 'high', 'xhigh'].includes(effort), 'Role effort has no verified Claude mapping.');
  // Inherit the parent's native permission mode. The tool filter enforces the read-only subset
  // even when the parent accepts edits, and cannot widen parent deny rules.
  return { description: data.description, prompt: data.developer_instructions, model: 'inherit',
    tools: readTools, ...(effort && { effort }) };
}

export function prepareClaudeAgents(requests, { assets, snapshot, boundedFile, readShape, root, workspace, ambient, argv, version }) {
  const definitions = Object.create(null);
  if (!requests.length) return { rows: [], definitions };
  const keys = new Set(requests.map(({ id }) => id.toLowerCase()));
  let native, library, failure, libraryFailure;
  const reasonOf = error => error instanceof AcmError ? error.message : 'A Claude agent source is unreadable.';
  try {
    check(process.platform === 'linux', 'Claude agent projection has only been verified on Linux.');
    check(version === undefined || version === verifiedClaudeDiscoveryVersion, 'The active Claude version has no verified role tool-filter contract.');
    native = nativeAgents(snapshot, boundedFile, readShape, root, workspace, ambient, argv, keys);
  } catch (error) { failure = reasonOf(error); }
  if (!failure && requests.some(({ id, mode }) => mode !== 'disabled' && !native.has(id.toLowerCase()))) {
    try { library = libraryAgents(assets, snapshot, boundedFile, keys); }
    catch (error) { libraryFailure = reasonOf(error); }
  }
  const rows = requests.map(row => {
    const { id, mode } = row;
    const sources = native?.get(id.toLowerCase());
    if (sources) return { ...row, status: 'native-role-preserved', sources,
      reason: 'A same-name native role owns this ID. Effective permissions belong to Claude.' };
    if (mode === 'disabled') return { ...row, status: 'session-omitted' };
    const original = library?.get(id.toLowerCase());
    const librarySource = original && { sources: [{ scope: 'library', file: original.file }] };
    try {
      check(!failure, failure);
      check(roleName.test(id) && !excludedNames.has(id.toLowerCase()), 'This role name collides with Claude native discovery.');
      check(!libraryFailure, libraryFailure);
      check(original?.data.name === id, 'No exact-name definition was found in the trusted subagent library.');
      const definition = projectReviewRole(original.data);
      definitions[id] = definition;
      return { ...row, status: 'session-role-read-only', ...librarySource,
        model: definition.model, tools: definition.tools, effort: definition.effort,
        interactiveName: `${claudeSessionPlugin}:${id}`,
        descriptionBytes: Buffer.byteLength(definition.description), instructionBytes: Buffer.byteLength(definition.prompt),
        reason: 'This role inherits the Claude model and offers only native file reads and searches.' };
    } catch (error) { return { ...row, ...librarySource, status: 'unverified', reason: reasonOf(error) }; }
  });
  return { rows, definitions };
}

export function stageClaudeAgents(stage, plugin, definitions, argv) {
  const entries = Object.entries(definitions ?? {});
  if (!entries.length || claudeHasOption(argv, ['--agents'])) return {};
  if (claudeHasOption(argv, ['--print', '-p'])) {
    const file = path.join(stage, 'agents.json');
    fs.writeFileSync(file, JSON.stringify(definitions), { mode: 0o600 });
    return { args: ['--agents', file] };
  }
  // Only print mode accepts --agents with a private file. Interactive CLI
  // sessions load the same tool allowlist through the native plugin format.
  const directory = path.join(plugin, 'agents');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  for (const [id, { description, prompt, tools, model, effort }] of entries) {
    const header = ['---', `name: ${id}`, `description: ${JSON.stringify(description)}`,
      `tools: ${JSON.stringify(tools)}`, `model: ${model}`, ...(effort ? [`effort: ${effort}`] : []), '---'];
    fs.writeFileSync(path.join(directory, `${id}.md`), `${header.join('\n')}\n${prompt}`, { mode: 0o600 });
  }
  return { pluginAgents: true };
}
