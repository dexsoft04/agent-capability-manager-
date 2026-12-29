import path from 'node:path';
import { isId, isRelative, own, requireThat } from './config.mjs';

export const skillModes = ['visible', 'explicit', 'disabled'];
export const managedHookEngines = ['codex', 'claude', 'pi'];
const states = {
  skills: skillModes,
  mcp: ['enabled', 'required', 'disabled'],
  subagents: ['enabled', 'disabled'],
  workflows: ['explicit', 'disabled'],
  hooks: ['enabled', 'required', 'disabled'],
};
const nativeId = id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id);
const hasDescriptions = kind => kind === 'skills' || kind === 'mcp';
const documentPath = (file, kind) => isRelative(file) &&
  (kind === 'rules' ? /^AGENTS(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)?\.md$/.test(path.posix.basename(file)) :
    file.endsWith('.md') && !/^agents(?:\.override)?\.md$/i.test(path.posix.basename(file)));
const keys = (data, allowed, label) => requireThat(data && typeof data === 'object' && !Array.isArray(data) &&
  Object.keys(data).every(key => allowed.includes(key)), `${label} 含无效字段`, 'ASSEMBLY_CONFIG');

const launchVariableName = /^[A-Za-z_][A-Za-z0-9_]*$/;
const agentKeyReference = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)+$/;

export function validateLaunchVariables(data, label, approvals = false) {
  requireThat(data && typeof data === 'object' && !Array.isArray(data),
    `${label} must be a TOML table.`, 'LAUNCH_ENV');
  for (const [name, value] of Object.entries(data)) {
    const normalized = name.toUpperCase();
    requireThat(launchVariableName.test(name), `${label} has an invalid variable name.`, 'LAUNCH_ENV');
    if (approvals) {
      requireThat(typeof value === 'string' && agentKeyReference.test(value),
        `${label} must map each variable to an agent-key group/entry reference.`, 'LAUNCH_ENV');
    } else if (typeof value === 'string') {
      requireThat(!value.includes('\0'), `${label} cannot contain NUL values.`, 'LAUNCH_ENV');
    } else {
      keys(value, ['agent_key'], label);
      requireThat(normalized !== 'PATH' && typeof value.agent_key === 'string' && agentKeyReference.test(value.agent_key),
        `${label} requires a valid agent_key group/entry reference. PATH requires a plain string.`, 'LAUNCH_ENV');
    }
  }
}

export function mergeLaunchVariables(shared, profile) {
  return mergeLaunchVariableLayers([[null, shared], [null, profile]]);
}

export function selectedEnvLayers(policy, names) {
  return [[null, policy], ...orderedEnvNames(policy.acmProfiles, names).map(name => [name, policy.acmProfiles[name]])];
}

export function orderedEnvNames(profiles, names) {
  const active = new Set(), added = new Set(), included = new Set(), order = [];
  function visit(name) {
    requireThat(own(profiles, name), `ACM env does not exist: ${name}.`, 'ACM_PROFILE_SOURCE');
    requireThat(!active.has(name), `ACM env include cycle: ${[...active, name].join(' → ')}.`, 'ACM_PROFILE_SOURCE');
    if (added.has(name)) return;
    active.add(name);
    for (const dependency of profiles[name].include ?? []) {
      included.add(dependency);
      visit(dependency);
    }
    active.delete(name);
    added.add(name);
    order.push(name);
  }
  for (const name of names) visit(name);
  if (!included.size) return [...names];
  // An explicit repeat of an included env has the same place as the include.
  added.clear();
  order.length = 0;
  for (const name of names.filter(name => !included.has(name))) {
    if (added.has(name)) order.push(name);
    else visit(name);
  }
  return order;
}

export function mergeLaunchVariableLayers(layers, conflicts) {
  const variables = new Map();
  for (const [source, layer] of layers) {
    for (const [name, value] of Object.entries(layer?.launch?.env ?? {})) {
      const normalized = name.toUpperCase();
      const previous = variables.get(normalized);
      if (conflicts && previous && (typeof value === 'string' || typeof previous.value === 'string'
        ? value !== previous.value : value.agent_key !== previous.value.agent_key)) {
        conflicts.push({ kind: 'launch.env', name, from: previous.source, to: source });
      }
      variables.set(normalized, { name, value, source });
    }
  }
  return [...variables.values()].map(({ name, value }) => [name, value]);
}

export function validateAssemblyLayer(data, label, shared = false) {
  keys(data, [...Object.keys(states), 'rules', 'instructions', 'launch', ...(shared ? ['version'] : ['include'])], label);
  if (shared) requireThat(data.version === 2, '装配配置需要 version = 2', 'ASSEMBLY_CONFIG');
  if (own(data, 'include')) {
    requireThat(Array.isArray(data.include) && data.include.length <= 64 && data.include.every(isId) &&
      new Set(data.include).size === data.include.length, `${label}.include requires distinct env names.`, 'ASSEMBLY_CONFIG');
  }
  if (own(data, 'launch')) {
    keys(data.launch, ['env'], `${label}.launch`);
    if (own(data.launch, 'env')) validateLaunchVariables(data.launch.env, `${label}.launch.env`);
  }
  for (const kind of ['rules', 'instructions']) {
    if (!own(data, kind)) continue;
    keys(data[kind], ['file'], `${label}.${kind}`);
    requireThat(documentPath(data[kind].file, kind), `${label}.${kind}.file 需要有效的相对 Markdown 路径`, 'ASSEMBLY_CONFIG');
  }
  if (own(data, 'hooks')) {
    keys(data.hooks, [...states.hooks, 'require_native', 'managed', 'codex_accounts'], `${label}.hooks`);
    requireThat(!own(data.hooks, 'require_native') || typeof data.hooks.require_native === 'boolean',
      `${label}.hooks.require_native 需要布尔值`, 'ASSEMBLY_CONFIG');
    if (own(data.hooks, 'managed')) {
      keys(data.hooks.managed, managedHookEngines, `${label}.hooks.managed`);
      for (const [engine, ids] of Object.entries(data.hooks.managed)) {
        requireThat(Array.isArray(ids) && ids.length <= 64 && ids.every(isId) && new Set(ids).size === ids.length,
          `${label}.hooks.managed.${engine} requires distinct Hook IDs.`, 'ASSEMBLY_CONFIG');
      }
    }
    if (own(data.hooks, 'codex_accounts')) {
      const scopes = data.hooks.codex_accounts;
      requireThat(shared && scopes && typeof scopes === 'object' && !Array.isArray(scopes) && Object.keys(scopes).length <= 32 &&
        Object.entries(scopes).every(([name, ids]) => isId(name) && Array.isArray(ids) && ids.length <= 64 &&
          ids.every(isId) && new Set(ids).size === ids.length), `${label}.hooks.codex_accounts needs account IDs and distinct Hook IDs.`, 'ASSEMBLY_CONFIG');
    }
  }
  for (const [kind, modes] of Object.entries(states)) {
    if (!own(data, kind)) continue;
    if (kind !== 'hooks') keys(data[kind], hasDescriptions(kind) ? [...modes, 'descriptions'] : modes, `${label}.${kind}`);
    for (const [mode, ids] of Object.entries(data[kind])) {
      if (['require_native', 'managed', 'codex_accounts'].includes(mode) || hasDescriptions(kind) && mode === 'descriptions') continue;
      requireThat(Array.isArray(ids) && ids.every(kind === 'skills' || kind === 'workflows' ? isId : nativeId),
        `${label}.${kind}.${mode} 需要有效的 ID 列表`, 'ASSEMBLY_CONFIG');

    }
  }
  return data;
}

export function capabilityDescriptions(layers, kind) {
  const descriptions = new Map();
  const validId = kind === 'mcp' ? nativeId : isId;
  for (const [, layer] of layers) {
    const table = layer[kind]?.descriptions;
    if (!table || typeof table !== 'object' || Array.isArray(table)) continue;
    for (const [id, value] of Object.entries(table)) {
      if (!validId(id) || typeof value !== 'string' || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value)) continue;
      const purpose = value.trim();
      if (purpose && [...purpose].length <= 160) descriptions.set(id.toLowerCase(), purpose);
    }
  }
  return descriptions;
}

export function mergeAssembly(shared, profile = {}) {
  return mergeAssemblyLayers([[null, shared], [null, profile]]);
}

export function mergeAssemblyLayers(layers, conflicts) {
  const result = {};
  for (const kind of ['rules', 'instructions']) {
    let previous;
    for (const [source, layer] of layers) {
      const file = layer[kind]?.file;
      if (!file) continue;
      if (conflicts && previous && previous.file !== file) conflicts.push({ kind, name: 'file', from: previous.source, to: source });
      previous = { file, source };
    }
    if (previous) result[kind] = { file: previous.file };
  }
  for (const kind of Object.keys(states)) {
    const selected = new Map();
    for (const [source, layer] of layers) {
      for (const [mode, ids] of Object.entries(layer[kind] ?? {})) {
        if (['require_native', 'managed', 'codex_accounts'].includes(mode) || hasDescriptions(kind) && mode === 'descriptions') continue;
        for (const id of ids) {
          const previous = selected.get(id.toLowerCase());
          if (conflicts && previous && previous.mode !== mode) conflicts.push({ kind, name: id, from: previous.source, to: source });
          selected.set(id.toLowerCase(), { id, mode, source });
        }
      }
    }
    const rows = [...selected.values()].sort((a, b) => a.id.localeCompare(b.id, 'en')).map(({ id, mode }) =>
      mode === 'required' ? { id, mode: 'enabled', required: true } : { id, mode });
    result[kind] = kind === 'hooks' ? { require_native: layers.some(([, layer]) => layer.hooks?.require_native === true),
      ...(rows.length && { selection: rows }) } : rows;
  }
  const managed = Object.assign({}, ...layers.map(([, layer]) => layer.hooks?.managed));
  if (Object.keys(managed).length) result.hooks.managed = managed;
  const codexAccounts = Object.assign({}, ...layers.map(([, layer]) => layer.hooks?.codex_accounts));
  if (Object.keys(codexAccounts).length) {
    requireThat(!managed.codex?.length, 'Choose Codex Hook IDs by account or engine in the effective env, never both.', 'ASSEMBLY_CONFIG');
    result.hooks.codex_accounts = codexAccounts;
  }
  return result;
}

export function hasAssemblyRequests(assembly, engine) {
  return assembly && (assembly.rules || assembly.instructions || assembly.hooks.require_native || assembly.hooks.selection?.length ||
    (engine ? assembly.hooks.managed?.[engine]?.length : Object.values(assembly.hooks.managed ?? {}).some(ids => ids.length)) ||
    ((!engine || engine === 'codex') && assembly.hooks.codex_accounts) ||
    Object.keys(states).some(kind => kind !== 'hooks' && assembly[kind].length));
}

export function compareAssembly(current, desired) {
  const differences = {};
  for (const kind of ['rules', 'instructions']) {
    const from = current?.[kind]?.file ?? null;
    const to = desired?.[kind]?.file ?? null;
    if (from !== to) differences[kind] = { from, to };
  }
  for (const kind of Object.keys(states)) {
    const rows = layer => kind === 'hooks' ? layer?.hooks?.selection : layer?.[kind];
    const modes = layer => new Map((rows(layer) ?? []).map(({ id, mode, required }) => [id, required ? 'required' : mode]));
    const before = modes(current), after = modes(desired);
    const ids = [...new Set([...before.keys(), ...after.keys()])].sort();
    const changes = ids.filter(id => before.get(id) !== after.get(id))
      .map(id => ({ id, from: before.get(id) ?? null, to: after.get(id) ?? null }));
    if (changes.length) differences[kind] = changes;
  }
  const from = current?.hooks?.require_native === true;
  const to = desired?.hooks?.require_native === true;
  if (from !== to) differences.requireNativeHooks = { from, to };
  const managed = managedHookEngines.flatMap(engine => {
    const from = current?.hooks?.managed?.[engine] ?? [];
    const to = desired?.hooks?.managed?.[engine] ?? [];
    return JSON.stringify(from) === JSON.stringify(to) ? [] : [{ engine, from, to }];
  });
  if (managed.length) differences.managedHooks = managed;
  if (JSON.stringify(current?.hooks?.codex_accounts ?? {}) !== JSON.stringify(desired?.hooks?.codex_accounts ?? {})) {
    differences.codexHookAccounts = { from: current?.hooks?.codex_accounts ?? {}, to: desired?.hooks?.codex_accounts ?? {} };
  }
  return differences;
}
