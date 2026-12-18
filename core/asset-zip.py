"""Deterministic, bounded ZIP transport for the ACM asset subset only."""
from pathlib import Path
import os
import posixpath
import stat
import sys
import zipfile

ROOTS = ('acm', 'rules', 'instructions', 'skills/personal', 'skills/third-party',
         'skills/references', 'agents', 'hooks', 'workflows', 'mcp')
MAX_BYTES = 64 * 1024 * 1024
MAX_FILES = 12000


def check(ok):
    if not ok:
        raise ValueError('Invalid asset bundle')


def allowed(name):
    parts = name.split('/')
    return (any(name.startswith(root + '/') for root in ROOTS)
            and not any(not p or p.startswith('.') or p.lower() in {
                'auth.json', 'credentials.json', 'device.toml', 'node_modules', '__pycache__',
                'id_rsa', 'id_ed25519', 'cookies', 'memory.md', 'memories'
            } or p.lower().endswith(('.pem', '.key', '.pyc', '.log', '.p12', '.db', '.sqlite')) for p in parts)
            and not any(ord(c) < 32 or c in '\\:' for c in name)
            and (parts[0] != 'acm' or name == 'acm/config.toml'
                 or (len(parts) == 3 and parts[1] == 'profiles' and parts[2].endswith('.toml'))))


def pack(source, output):
    check(source.is_absolute() and source.resolve(strict=True) == source)
    paths = []
    for root in ROOTS:
        folder = source / root
        if not os.path.lexists(folder):
            continue
        check(folder.is_dir() and folder.resolve() == folder)
        for directory, dirs, names in os.walk(folder, onerror=lambda error: sys.exit(2)):
            dirs[:] = [d for d in dirs if not d.startswith('.') and d not in ('__pycache__', 'node_modules')]
            check(all(not (Path(directory) / d).is_symlink() for d in dirs))
            for filename in names:
                file = Path(directory) / filename
                name = file.relative_to(source).as_posix()
                if filename.startswith('.') or filename.endswith(('.pyc', '.log')):
                    continue
                check(allowed(name))
                paths.append(name)
                check(len(paths) <= MAX_FILES)
    check('acm/config.toml' in paths)
    total = 0
    with zipfile.ZipFile(output, 'x') as archive:
        for name in sorted(paths):
            file = source / name
            meta = file.lstat()
            total += meta.st_size
            check(total <= MAX_BYTES)
            info = zipfile.ZipInfo(name)
            info.create_system = 3
            if file.is_symlink():
                data = os.readlink(file).encode()
                mode = stat.S_IFLNK | 0o777
            else:
                check(stat.S_ISREG(meta.st_mode) and meta.st_nlink == 1)
                data = file.read_bytes()
                mode = stat.S_IFREG | (0o700 if meta.st_mode & 0o111 else 0o600)
            info.external_attr = mode << 16
            archive.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=6)


def unpack(source, output):
    check(source.stat().st_size <= MAX_BYTES)
    output.mkdir(mode=0o700)
    with zipfile.ZipFile(source) as archive:
        entries = archive.infolist()
        check(len(entries) <= MAX_FILES and sum(f.file_size for f in entries) <= MAX_BYTES)
        seen, links = set(), {}
        for spec in entries:
            name = spec.filename
            check(allowed(name) and name.casefold() not in seen and spec.orig_filename == name)
            seen.add(name.casefold())
            file = output / name
            file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            mode = spec.external_attr >> 16
            if stat.S_ISLNK(mode):
                target = archive.read(spec).decode()
                dest = posixpath.normpath(posixpath.join(posixpath.dirname(name), target))
                check(not target.startswith('/') and allowed(dest) and name.split('/')[0] == dest.split('/')[0]
                      and name.split('/')[0] in ('skills', 'agents') and posixpath.relpath(dest, posixpath.dirname(name)) == target)
                links[file] = target
            else:
                check(stat.S_ISREG(mode))
                with file.open('xb') as stream:
                    stream.write(archive.read(spec))
                file.chmod(0o700 if mode & 0o111 else 0o600)
        for file, target in links.items():
            dest = (file.parent / target).resolve(strict=True)
            check(dest.is_relative_to(output) and dest.is_file() and dest not in links)
            file.symlink_to(target)


if __name__ == '__main__':
    os.umask(0o077)
    action, source, output = sys.argv[1:]
    {'pack': pack, 'unpack': unpack}[action](Path(source), Path(output))
