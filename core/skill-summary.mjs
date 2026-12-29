import fs from 'node:fs';

// The browser displays only the public name and description fields from a
// bounded SKILL.md header. Complex YAML values are intentionally ignored.
function field(front, key) {
  const matches = [...front.matchAll(new RegExp(`^${key}[ \\t]*:[ \\t]*(.*)$`, 'gm'))];
  if (matches.length !== 1) return;
  const [line, value] = matches[0];
  const rest = front.slice(matches[0].index + line.length + 1);
  const continuation = /^(?:[ \t]+[^\n]*\n?|\n)*/.exec(rest)[0];
  if (/^[>|][+-]?[ \t]*(?:#.*)?$/.test(value)) return continuation;
  if (value.startsWith('"')) {
    try { return JSON.parse(value); } catch { return; }
  }
  if (value.startsWith("'")) {
    const quoted = /^'((?:[^']|'')*)'[ \t]*(?:#.*)?$/.exec(value);
    return quoted?.[1].replaceAll("''", "'");
  }
  if (!value || /^[\[{>*&!@|]/.test(value)) return;
  return value.replace(/[ \t]+#.*$/, '') + (continuation.trim() ? '\n' + continuation : '');
}

export function skillSummary(text, id) {
  const front = /^(?:\uFEFF)?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)?.[1];
  if (front === undefined) return;
  const fields = front.replaceAll('\r\n', '\n');
  if (field(fields, 'name')?.trim() !== id) return;
  const ownership = /^metadata:[ \t]*\n(?:[ \t]+[^\n]*\n)*?[ \t]+ownership:[ \t]*(personal|third-party)[ \t]*$/m.exec(fields)?.[1];
  const metadata = ownership ? { origin: ownership === 'personal' ? 'self-developed' : ownership } : {};
  const description = field(fields, 'description')?.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\s+/gu, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
  if (!description || /(?:\b(?:api[_ -]?key|password|secret|token|authorization)\s*[:=]|\bBearer\s+\S+|-----BEGIN |\b(?:sk-[\w-]{12,}|gh[pousr]_[\w]{12,}|AKIA[A-Z0-9]{16})\b|\$\(|```|^\$\s|^`?(?:sudo|curl|wget|python3?|bash|sh|export)\s)/i.test(description)) {
    return metadata;
  }
  return { ...metadata, description };
}

export function readSkillSummary(file, id) {
  try {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    try {
      if (!fs.fstatSync(fd).isFile()) return;
      const buffer = Buffer.alloc(8192);
      return skillSummary(buffer.subarray(0, fs.readSync(fd, buffer)).toString('utf8'), id);
    } finally { fs.closeSync(fd); }
  } catch { /* An unreadable header provides no display metadata. */ }
}

export function skillPurpose(description) {
  if (!description) return '暂无用途说明';
  const characters = [...description];
  return characters.length <= 160 ? description : characters.slice(0, 159).join('') + '…';
}
