import { TextDecoder } from 'node:util';
import { AcmError, isRelative, parseConfigJson } from './config.mjs';

export const hookDefinition = 'hooks/hooks.json';
export const hookFileLimit = 16 * 1024;
export const isHookId = id => isRelative(id) && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id);
const fields = (value, allowed) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).every(key => allowed.includes(key));
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const pluginRoot = '${PLUGIN_ROOT}';

function hookText(member, take) {
  const row = take(member);
  if (!row) throw new AcmError('HOOK_DEPENDENCY', `Hook requires ${member}.`);
  const raw = Buffer.from(row.data, 'base64');
  if (raw.length > hookFileLimit || row.executable && !member.startsWith('scripts/')) {
    throw new AcmError('HOOK_DEFINITION', 'Invalid Hook file size or executable mode.');
  }
  try { return utf8.decode(raw); }
  catch { throw new AcmError('HOOK_DEFINITION', 'Hook material must use UTF-8.'); }
}

// Native JSON and PLUGIN_ROOT are kept byte-for-byte. The restricted script
// has one statically known input and only emits an informational native reply.
export function hookMembers(id, take) {
  const description = parseConfigJson(hookText(hookDefinition, take), 'Codex Hook definition');
  const script = `scripts/${id}.sh`;
  const event = description?.hooks?.SessionStart;
  const group = Array.isArray(event) && event.length === 1 ? event[0] : null;
  const handler = Array.isArray(group?.hooks) && group.hooks.length === 1 ? group.hooks[0] : null;
  if (!fields(description, ['description', 'hooks']) ||
      description.description !== undefined && !(typeof description.description === 'string' && /^[ -~]{1,160}$/.test(description.description)) ||
      !fields(description.hooks, ['SessionStart']) || !fields(group, ['matcher', 'hooks']) || group.matcher !== '^startup$' ||
      !fields(handler, ['type', 'command', 'timeout']) || handler.type !== 'command' ||
      handler.command !== `/bin/sh "${pluginRoot}/${script}"` ||
      handler.timeout !== undefined && !(Number.isSafeInteger(handler.timeout) && handler.timeout >= 1 && handler.timeout <= 30)) {
    throw new AcmError('HOOK_DEFINITION', 'Expected a single startup SessionStart command for the matching plugin-relative Hook script.');
  }

  const lines = hookText(script, take).split('\n');
  const read = /^IFS= read -r payload < "\$\{PLUGIN_ROOT\}\/(data\/[a-z0-9]+(?:-[a-z0-9]+)*\.json)" \|\| exit 1$/.exec(lines[1] ?? '');
  if (lines.length !== 4 || lines[0] !== '#!/bin/sh' || !read ||
      lines[2] !== "printf '%s\\n' \"$payload\"" || lines[3] !== '') {
    throw new AcmError('HOOK_DEFINITION', 'Hook script must only read a named bundle JSON line and print it.');
  }
  const input = read[1];
  const reply = hookText(input, take);
  const value = parseConfigJson(reply, 'Hook input document');
  if (!/^[^\r\n]+\n$/.test(reply) || !fields(value, ['systemMessage']) ||
      typeof value.systemMessage !== 'string' || !/^[ -~]{1,512}$/.test(value.systemMessage)) {
    throw new AcmError('HOOK_DEFINITION', 'Expected one newline-terminated informational Hook JSON object.');
  }
  return [hookDefinition, script, input];
}
