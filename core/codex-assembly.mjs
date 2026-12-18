import { createHash } from 'node:crypto';
import { encodeToml, requireThat } from './config.mjs';

// Build native documents in memory only. Environment references are bindings
// for the operator, never values to be expanded or sent to a child process.
export function assembleCodex(data) {
  const { common, user = '', developer } = data.instructions;
  const documents = new Map([['AGENTS.md', common + user]]);
  const config = { ...data.settings, mcp_servers: {}, skills: { config: [] } };
  if (developer) config.developer_instructions = developer;
  const bindings = {};
  for (const [id, { environmentRefs, ...server }] of Object.entries(data.mcp)) {
    requireThat(!['__proto__', 'constructor', 'prototype'].includes(id), 'Invalid MCP name');
    config.mcp_servers[id] = server;
    if (environmentRefs) bindings[id] = environmentRefs;
  }
  const modes = { inherit: 0, visible: 0, explicit: 0, disabled: 0 };
  for (const row of Object.values(data.skills)) {
    modes[row.mode]++;
    for (const path of row.disabledPaths ?? []) config.skills.config.push({ path, enabled: false });
  }
  if (data.hookSource === 'hooks.json') documents.set('hooks.json', JSON.stringify({ hooks: data.hooks }, null, 2));
  if (data.hookSource === 'config.toml') config.hooks = data.hooks;
  documents.set('config.toml', encodeToml(config));
  for (const { source, ...participant } of Object.values(data.participants)) {
    requireThat(!documents.has(source), 'Duplicate Codex participant target');
    documents.set(source, encodeToml(participant));
  }
  const dependencies = new Map(Object.entries(data.dependencies));
  for (const workflow of Object.values(data.workflows ?? {})) {
    for (const [file, digest] of Object.entries(workflow.dependencies)) {
      requireThat(!dependencies.has(file) || dependencies.get(file) === digest, 'Conflicting Codex dependencies');
      dependencies.set(file, digest);
    }
  }
  const files = [...documents].map(([name, text]) => ({
    name, bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex'),
  }));
  const summary = { status: 'preview-only', modes, files, bindings, dependencies: Object.fromEntries(dependencies),
    workflows: Object.keys(data.workflows ?? {}), participants: Object.keys(data.participants),
    servers: Object.keys(data.mcp), hookEvents: Object.keys(data.hooks ?? {}) };
  return { documents, summary };
}
