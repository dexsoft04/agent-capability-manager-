"""Read/write portable file records without extracting paths from an archive."""
import base64
import io
import json
import stat
import sys
import zipfile

MAX_FILES = 4096
MAX_FILE = 8 * 1024 * 1024
MAX_TOTAL = 64 * 1024 * 1024


def unpack(buffer):
    with zipfile.ZipFile(io.BytesIO(buffer), "r") as archive:
        items = archive.infolist()
        if not items or len(items) > MAX_FILES or sum(i.file_size for i in items) > MAX_TOTAL:
            raise ValueError("archive limits")
        result = {}
        names = set()
        for item in items:
            name = item.orig_filename
            folded = name.casefold()
            mode = item.external_attr >> 16
            if (name != item.filename or not name.isascii() or folded in names or
                    item.is_dir() or stat.S_IFMT(mode) not in (0, stat.S_IFREG) or
                    mode & (stat.S_ISUID | stat.S_ISGID | stat.S_ISVTX) or
                    item.flag_bits & 1 or item.file_size > MAX_FILE or
                    item.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)):
                raise ValueError("invalid archive member")
            names.add(folded)
            with archive.open(item) as stream:
                data = stream.read(item.file_size + 1)
            if len(data) != item.file_size:
                raise ValueError("inconsistent archive length")
            result[name] = {"data": base64.b64encode(data).decode("ascii"), "executable": bool(mode & 0o111)}
        return json.dumps(result, separators=(",", ":")).encode("ascii")


def pack(data):
    files = json.loads(data)
    result = io.BytesIO()
    with zipfile.ZipFile(result, "w", compression=zipfile.ZIP_DEFLATED, allowZip64=False) as archive:
        for name, record in sorted(files.items()):
            item = zipfile.ZipInfo(name)
            item.create_system = 3
            item.external_attr = (stat.S_IFREG | (0o700 if record["executable"] else 0o600)) << 16
            item.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(item, base64.b64decode(record["data"], validate=True))
    return result.getvalue()


try:
    reader = sys.stdin.buffer
    mode = sys.argv[1]
    limit = MAX_TOTAL + 1024 * 1024 if mode == "read" else 100 * 1024 * 1024
    raw = reader.read(limit + 1)
    if len(raw) > limit:
        raise ValueError("archive stream too large")
    sys.stdout.buffer.write(unpack(raw) if mode == "read" else pack(raw))
except (ValueError, RuntimeError, OSError, zipfile.BadZipFile, NotImplementedError, KeyError):
    sys.exit(2)
