import fs from 'node:fs';
import path from 'node:path';

export function sameSkillPackage(first, second) {
  if (first === second) return true;
  let remaining = 24 * 1024 * 1024;
  let entries = 0;
  try {
    const left = path.dirname(first), right = path.dirname(second);
    function compare(relative) {
      if (++entries > 1000) return false;
      const a = path.join(left, relative), b = path.join(right, relative);
      const file = fs.lstatSync(a), other = fs.lstatSync(b);
      if (file.isDirectory() && other.isDirectory()) {
        const names = fs.readdirSync(a).sort(), peers = fs.readdirSync(b).sort();
        return names.length === peers.length && names.every((name, index) =>
          name === peers[index] && compare(path.join(relative, name)));
      }
      if (file.isSymbolicLink() && other.isSymbolicLink()) {
        const link = fs.readlinkSync(a);
        if (path.isAbsolute(link) || link !== fs.readlinkSync(b)) return false;
        const destination = path.relative(left, fs.realpathSync(a));
        return destination !== '..' && !destination.startsWith('..' + path.sep) &&
          !path.isAbsolute(destination) && fs.realpathSync(b) === path.join(right, destination);
      }
      return file.isFile() && other.isFile() && file.size === other.size &&
        Boolean(file.mode & 0o111) === Boolean(other.mode & 0o111) && (remaining -= file.size) >= 0 &&
        fs.readFileSync(a).equals(fs.readFileSync(b));
    }
    return compare('');
  } catch {
    return false;
  }
}
