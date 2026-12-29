import fs from 'node:fs';
import path from 'node:path';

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

function skillFrontmatter(text, id) {
  const front = /^(?:\uFEFF)?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)?.[1];
  if (front === undefined) return;
  const fields = front.replaceAll('\r\n', '\n');
  if (field(fields, 'name')?.trim() !== id) return;
  return fields;
}

export function skillSummary(text, id) {
  const fields = skillFrontmatter(text, id);
  if (fields === undefined) return;
  const ownership = /^metadata:[ \t]*\n(?:[ \t]+[^\n]*\n)*?[ \t]+ownership:[ \t]*(personal|third-party)[ \t]*$/m.exec(fields)?.[1];
  const metadata = ownership ? { origin: ownership === 'personal' ? 'self-developed' : ownership } : {};
  const description = field(fields, 'description')?.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\s+/gu, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
  if (!description || /(?:\b(?:api[_ -]?key|password|secret|token|authorization)\s*[:=]|\bBearer\s+\S+|-----BEGIN |\b(?:sk-[\w-]{12,}|gh[pousr]_[\w]{12,}|AKIA[A-Z0-9]{16})\b|\$\(|```|^\$\s|^`?(?:sudo|curl|wget|python3?|bash|sh|export)\s)/i.test(description)) {
    return metadata;
  }
  return { ...metadata, description };
}

function readText(file, limit, noFollow = false) {
  try {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK |
      (noFollow ? fs.constants.O_NOFOLLOW ?? 0 : 0));
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || (noFollow && stat.size > limit)) return;
      const buffer = Buffer.alloc(limit);
      return buffer.subarray(0, fs.readSync(fd, buffer)).toString('utf8');
    } finally { fs.closeSync(fd); }
  } catch { /* An unreadable header provides no display metadata. */ }
}

export function readSkillSummary(file, id) {
  const text = readText(file, 8192);
  if (text !== undefined) return skillSummary(text, id);
}

const authorKey = /^(?:author|"author"|'author')[ \t]*:/gm;
const metaKey = /^(?:metadata|"metadata"|'metadata')[ \t]*:/gm;
const email = /[\p{L}\p{N}\p{M}.!#$%&'*+/=?^`{|}~-]+@[\p{L}\p{N}\p{M}.-]+/u;

function authorLabel(value) {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cf}\u2028\u2029\ufffd]/u.test(value)) return;
  const name = value.replace(/\s+<[^<>\s]+@[^<>\s]+>(?:\s+\(https?:\/\/[^()\s]+\))?$/u, '').trim();
  if (name && name.length <= 512 && /[\p{L}\p{N}]/u.test(name) &&
      !email.test(name) && !/[<>]/u.test(name) && !/^(?:null|true|false|unknown|n\/a|[\d.]+)$/iu.test(name)) return name;
}

function authorFields(fields) {
  const values = [];
  function collect(text) {
    const declarations = [...text.matchAll(authorKey)];
    for (const match of declarations) {
      const value = declarations.length === 1 ? field(text, match[0].slice(0, -1).trim()) : undefined;
      values.push(authorLabel(value));
    }
  }
  collect(fields);
  const metadata = [...fields.matchAll(metaKey)];
  if (metadata.length > 1) return [undefined];
  if (metadata.length) {
    const start = metadata[0].index + metadata[0][0].length;
    const block = /^[ \t]*(?:#.*)?\n((?: +[^\n]*\n?|\n)*)/.exec(fields.slice(start))?.[1];
    if (block) {
      const lines = block.split('\n').filter(line => /^ +\S/u.test(line));
      const indent = Math.min(...lines.map(line => /^ +/.exec(line)[0].length));
      collect(lines.filter(line => line[indent] !== ' ').map(line => line.slice(indent)).join('\n'));
    }
  }
  return values;
}

export function readSkillAuthor(file, id) {
  const text = readText(file, 8192);
  const fields = text === undefined ? undefined : skillFrontmatter(text, id);
  if (fields === undefined) return;
  const values = authorFields(fields);
  // Only a package named for this Skill can attribute it. Publisher, repository
  // and copyright fields do not establish who authored a Skill.
  try {
    const manifest = readText(path.join(path.dirname(fs.realpathSync(file)), 'package.json'), 64 * 1024, true);
    if (manifest !== undefined) {
      const pkg = JSON.parse(manifest);
      if ((pkg?.name === id || /^@[\w.-]+\/[\w.-]+$/.test(pkg?.name) && pkg.name.split('/')[1] === id) &&
          Object.hasOwn(pkg, 'author')) {
        const name = typeof pkg.author === 'object' ? pkg.author?.name : pkg.author;
        values.push((manifest.match(/"author"\s*:/g)?.length === 1) ? authorLabel(name) : undefined);
      }
    }
  } catch { /* An unreadable package does not establish authorship. */ }
  const authors = new Set(values);
  if (authors.size === 1) return values[0];
}
