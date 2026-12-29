import fs from 'node:fs';
import path from 'node:path';
import { AcmError, parseUserToml, requireThat } from './config.mjs';

const key = name => name.toLowerCase().replaceAll('-', '_');
const check = (condition, message) => requireThat(condition, message, 'PI_SESSION_ROLE');
const roleFields = new Set(['name', 'description', 'developer_instructions', 'sandbox_mode', 'model', 'model_reasoning_effort']);
const nativeThinking = new Set(['minimal', 'low', 'medium', 'high', 'xhigh']);

function reviewProjection(id, definition) {
  return {
    id,
    definition: {
      description: definition.description.trim(),
      systemPrompt: definition.developer_instructions.trim(),
      tools: ['read', 'grep', 'find', 'ls'],
      extensions: [],
      allowNestedSubagents: false,
      acceptanceRole: 'read-only',
      systemPromptMode: 'append',
      defaultContext: 'fresh',
      inheritProjectContext: true,
      inheritGlobalContext: true,
      ...(definition.model && { model: definition.model }),
      ...(definition.model_reasoning_effort && { thinking: definition.model_reasoning_effort }),
    },
  };
}

function roleDefinition(root, id, assets) {
  check(root, 'No trusted ACM role library is configured.');
  const files = fs.readdirSync(root).filter(file => file.endsWith('.toml') && key(file.slice(0, -5)) === key(id));
  check(files.length === 1, files.length ? 'Multiple ACM role files match the selection.' : 'The ACM role file is missing.');
  const file = path.join(root, files[0]);
  assets.trust(file);
  const definition = parseUserToml(assets.readAsset(root, files[0]), 'ACM role');
  check(definition.name === id && ['description', 'developer_instructions'].every(field =>
    typeof definition[field] === 'string' && definition[field].trim()), 'The ACM role name or required fields do not match.');
  return { file: files[0], definition };
}

export function inspectPiSessionRoles(rows, assets, argv = []) {
  const nativeDiscovery = 'preserved';
  const separator = argv.indexOf('--');
  const options = separator === -1 ? argv : argv.slice(0, separator);
  const hasExtensions = !options.includes('--no-extensions') && !options.includes('-ne');
  return rows.map(row => {
    if (row.mode === 'disabled') return { ...row, status: 'session-omitted', nativeDiscovery };
    if (!hasExtensions) return { ...row, status: 'native-option-preserved', nativeDiscovery };
    try {
      const { file, definition } = roleDefinition(assets.sourceRoot('subagents'), row.id, assets);
      const sandbox = definition.sandbox_mode;
      if (sandbox === 'read-only' && Object.keys(definition).every(field => roleFields.has(field)) &&
          (definition.model === undefined || typeof definition.model === 'string' && definition.model.trim() === definition.model && definition.model) &&
          (definition.model_reasoning_effort === undefined || nativeThinking.has(definition.model_reasoning_effort))) {
        const projection = reviewProjection(row.id, definition);
        return { ...row, file, status: 'session-role-read-only', nativeDiscovery, invocation: { tool: 'acm_review', role: row.id },
          requestedSandbox: sandbox, enforcement: 'native-tool-allowlist', projection };
      }
      let reason = 'No verified native Pi mapping for this ACM role contract.';
      if (sandbox === 'read-only') {
        reason = 'The read-only role contains fields that ACM cannot preserve in the native runtime agent.';
      } else if (sandbox === 'workspace-write') {
        reason = 'Pi runtime agents have no workspace-write sandbox or launcher field, and tool permissions do not constrain Bash.';
      }
      return { ...row, status: 'projection-unavailable', file, nativeDiscovery, reason,
        ...(['read-only', 'workspace-write'].includes(sandbox) && { requestedSandbox: sandbox }) };
    } catch (error) {
      return { ...row, status: 'unverified', nativeDiscovery,
        reason: error instanceof AcmError ? error.message : 'The trusted ACM role source is unreadable.' };
    }
  });
}

export function stagePiSessionRoles(stage, projections) {
  const file = path.join(stage, 'pi-session-roles.mjs');
  fs.writeFileSync(file, `import { randomUUID } from 'node:crypto';
import { Type } from 'typebox';
const roles = new Map(${JSON.stringify(projections.map(({ id, definition }) => [id, definition]))});

export default function (pi) {
  pi.on('session_start', (_event, ctx) => {
    if (!pi.getAllTools().some(tool => tool.name === 'subagent')) {
      const message = 'ACM Pi review roles require the active pi-subagents extension.';
      if (ctx.hasUI) ctx.ui.notify(message, 'warning');
      else console.error(message);
      return;
    }
    pi.registerTool({
      name: 'acm_review',
      label: 'ACM review',
      reachesTools: ['subagent'],
      description: 'Start an ACM read-only review in a native background subagent. ' +
        [...roles].map(([id, role]) => id + ': ' + role.description).join(' '),
      parameters: Type.Object({ role: Type.Union([...roles.keys()].map(id => Type.Literal(id))), task: Type.String({ minLength: 1 }) },
        { additionalProperties: false }),
      async execute(_id, { role, task }, signal, onUpdate, toolContext) {
        const definition = roles.get(role);
        if (!definition || !pi.getActiveTools().includes('subagent')) {
          throw new Error('The selected ACM review requires the native subagent tool to be active.');
        }
        // Keep the selected role independent of names in any native agent catalog.
        const name = 'acm.' + role + '.' + randomUUID();
        const request = { version: 1, name, definition };
        pi.events.emit('pi-subagents:runtime-agent-register:v1', request);
        if (!request.result?.ok) throw new Error('pi-subagents did not register the selected ACM review role.');
        const { registration } = request.result;
        try {
          const { result, isError } = await toolContext.executeTool('subagent',
            { agent: name, task, async: true, context: 'fresh' }, { signal, onUpdate });
          return { ...result, isError };
        } finally {
          registration.dispose();
        }
      },
    });
  });
}
`, { mode: 0o600 });
  return file;
}
