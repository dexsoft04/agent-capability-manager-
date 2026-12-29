import fs from 'node:fs';
import path from 'node:path';
import { AcmError, parseUserToml, requireThat } from './config.mjs';

const key = name => name.toLowerCase().replaceAll('-', '_');
const check = (condition, message) => requireThat(condition, message, 'PI_SESSION_ROLE');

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

export function inspectPiSessionRoles(rows, assets) {
  const nativeDiscovery = 'preserved';
  return rows.map(row => {
    if (row.mode === 'disabled') return { ...row, status: 'session-omitted', nativeDiscovery };
    try {
      const { file, definition } = roleDefinition(assets.sourceRoot('subagents'), row.id, assets);
      const sandbox = definition.sandbox_mode;
      let reason = 'No verified native Pi mapping for this ACM role contract.';
      if (sandbox === 'read-only') {
        reason = 'Pi runtime agents have a tool allowlist but no read-only sandbox or launcher field.';
      } else if (sandbox === 'workspace-write') {
        reason = 'Pi runtime agents have no workspace-write sandbox or launcher field, and tool permissions do not constrain Bash.';
      }
      if (row.id === 'reviewer') reason += ' The native reviewer name is reserved by pi-subagents.';
      return { ...row, status: 'projection-unavailable', file, nativeDiscovery, reason,
        ...(['read-only', 'workspace-write'].includes(sandbox) && { requestedSandbox: sandbox }) };
    } catch (error) {
      return { ...row, status: 'unverified', nativeDiscovery,
        reason: error instanceof AcmError ? error.message : 'The trusted ACM role source is unreadable.' };
    }
  });
}
