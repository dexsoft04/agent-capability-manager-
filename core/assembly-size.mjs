import { readSkillSummary } from './skill-summary.mjs';

export const skillOrigins = ['self', 'third-party', 'plugin', 'official'];
export const libraryOrigin = value => value === 'personal' || value === 'self-developed' ? 'self' :
  skillOrigins.includes(value) ? value : 'unknown';
export const contextSources = Symbol('ACM context sources');

export function skillIndexBytes(file, id) {
  const description = readSkillSummary(file, id)?.description;
  if (description) return Buffer.byteLength(`${id}\n${description}`);
}

const installedModes = new Set(['native-skill-matched', 'native-candidate', 'session-addition', 'prompt-filtered',
  'native-disabled', 'session-disabled', 'excluded']);
const countModes = rows => ({ visible: rows.filter(row => row.mode === 'visible').length,
  explicit: rows.filter(row => row.mode === 'explicit').length, disabled: rows.filter(row => row.mode === 'disabled').length });

export function assemblySize(skills = [], mcp = [], guidance = [], { inventoriesNativeSkills = false } = {}) {
  const active = skills.filter(row => installedModes.has(row.status));
  const unverified = skills.filter(row => !installedModes.has(row.status));
  const visible = active.filter(row => row.mode === 'visible');
  const servers = mcp.filter(row => ['native-configured', 'session-mcp-configured'].includes(row.status));
  const knownInstructions = guidance.filter(row => Number.isFinite(row?.bytes));
  if (!active.length && !servers.length && !knownInstructions.length) return;
  const estimate = {};
  const indexed = visible.filter(row => row.indexBytes !== undefined);
  if (indexed.length) estimate.skillIndexBytes = indexed.reduce((sum, row) => sum + row.indexBytes, 0);
  if (knownInstructions.length) estimate.instructionBytes = knownInstructions.reduce((sum, row) => sum + row.bytes, 0);
  const hasTools = servers.length > 0 && servers.every(row => Array.isArray(row.tools));
  const tools = hasTools ? servers.flatMap(row => row.tools) : undefined;
  if (tools?.length && tools.every(tool => tool.inputSchema !== undefined)) {
    estimate.mcpSchemaBytes = tools.reduce((sum, tool) => sum + Buffer.byteLength(JSON.stringify(tool.inputSchema)), 0);
  }
  const byOrigin = Object.fromEntries([...skillOrigins, 'unknown'].flatMap(origin => {
    const rows = active.filter(row => row.origin === origin);
    return rows.length ? [[origin, countModes(rows)]] : [];
  }));
  const modes = countModes(active);
  if (!modes.visible && unverified.some(row => row.mode === 'visible')) delete modes.visible;
  const result = {
    ...(active.length > 0 && { skills: { ...modes, byOrigin, ...(unverified.length > 0 && { unverified: countModes(unverified) }) } }),
    ...(servers.length > 0 && { mcp: { servers: servers.length, ...(hasTools && { tools: tools.length }) } }),
    ...(Object.keys(estimate).length > 0 && { contextBytes: Object.values(estimate).reduce((sum, value) => sum + value, 0), ...estimate }),
  };
  // The breakdown is advisory presentation data. Keep existing JSON, hashes and totals stable.
  const sumOrigin = origin => indexed.filter(row => row.origin === origin).reduce((sum, row) => sum + row.indexBytes, 0);
  const official = sumOrigin('official');
  const plugin = sumOrigin('plugin');
  Object.defineProperty(result, contextSources, { value: {
    ...(inventoriesNativeSkills && { official, plugin }),
    managed: result.contextBytes === undefined ? undefined : result.contextBytes - official - plugin,
  } });
  return result;
}
