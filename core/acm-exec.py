"""Replace the Unix ACM process with its target, preserving foreground job control."""

import json
from base64 import b64decode
import os
import signal
import subprocess
import sys


def fail(code, message, status):
    print(json.dumps({"error": {"code": code, "message": message}}), file=sys.stderr)
    sys.exit(status)


def resolve_key(helper, name, reference, ambient):
    try:
        result = subprocess.run(
            [helper, "--strict", reference], stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=ambient,
            timeout=5, check=True,
        )
        value = result.stdout
        if 0 < len(value) <= 64 * 1024 and b"\0" not in value:
            return value.decode("utf-8")
    except (OSError, subprocess.SubprocessError, UnicodeError):
        pass
    fail("LAUNCH_SECRET", f"agent-key lookup failed for {name}.", 2)


if sys.argv[1:] == ["--resolve-keys"]:
    plan = json.load(sys.stdin)
    print(json.dumps([
        [name, resolve_key(plan["helper"], name, value["agent_key"], os.environ)]
        for name, value in plan["variables"]
    ]))
    sys.exit(0)


bridge_key = "ACM_PROGRAM_LAUNCH_INTERNAL"
plan = json.loads(os.environ.pop(bridge_key))
chunks = plan.get("dotenvChunks", [])
dotenv = json.loads(b64decode("".join(os.environ.pop(name) for name in chunks))) if chunks else []
if "original" in plan:
    os.environ[bridge_key] = plan["original"]
if "lcCtype" in plan:
    os.environ["LC_CTYPE"] = plan["lcCtype"]
else:
    os.environ.pop("LC_CTYPE", None)

ambient = dict(os.environ)
environment = ambient.copy()
for name, value in plan["variables"]:
    environment[name] = (
        value if isinstance(value, str) else
        resolve_key(plan["helper"], name, value["agent_key"], ambient)
    )
environment.update(dotenv)

for signame in ("SIGPIPE", "SIGXFZ", "SIGXFSZ"):
    sig = getattr(signal, signame, None)
    if sig is not None:
        signal.signal(sig, signal.SIG_DFL)

target, *argv = sys.argv[1:]
try:
    os.execve(target, argv, environment)
except (OSError, ValueError):
    fail("PROGRAM_EXEC", "The operating system could not execute the requested program.", 126)
