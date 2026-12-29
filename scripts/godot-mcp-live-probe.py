#!/usr/bin/env python3
"""Exercise the installed Linux ACM Godot MCP with fresh Codex, Claude and Pi processes.

Requires Python 3.11+, strace, PATH ACM and its three native engines, and the
reviewed local godot-editor stdio definition. Only model responses are scripted.
"""

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import signal
import subprocess
import tempfile
import threading
import time
import tomllib


GODOT = re.compile(r"mcp__godot[-_]editor__get_godot_version$")
PROMPT = "Call only the Godot get_godot_version MCP tool once and return its result."
ABSENT = "GODOT_MCP_NOT_AVAILABLE"


def sse(event, body):
    return f"event: {event}\ndata: {json.dumps({'type': event, **body})}\n\n"


def codex_stream(name, args, text, model, round_no):
    ident = f"resp_fixture_{round_no}"
    if name:
        namespace, _, tool = name.rpartition("__")
        item = {"type": "function_call", "id": "fc_fixture", "call_id": "call_fixture",
                "namespace": namespace, "name": tool, "arguments": json.dumps(args), "status": "completed"}
    else:
        item = {"type": "message", "id": "msg_fixture", "role": "assistant", "status": "completed",
                "content": [{"type": "output_text", "text": text, "annotations": []}]}
    core = {"id": ident, "object": "response", "created_at": 1, "model": model, "error": None}
    usage = {"input_tokens": 1, "output_tokens": 1, "total_tokens": 2}
    return (sse("response.created", {"response": {**core, "status": "in_progress", "output": []}})
            + sse("response.output_item.added", {"output_index": 0, "item": item})
            + sse("response.output_item.done", {"output_index": 0, "item": item})
            + sse("response.completed", {"response": {**core, "status": "completed", "output": [item], "usage": usage}}))


def claude_stream(name, args, text, model):
    message = {"id": "msg_fixture", "type": "message", "role": "assistant", "model": model, "content": [],
               "stop_reason": None, "stop_sequence": None, "usage": {"input_tokens": 1, "output_tokens": 0}}
    block = ({"type": "tool_use", "id": "toolu_fixture", "name": name, "input": {}}
             if name else {"type": "text", "text": ""})
    delta = ({"type": "input_json_delta", "partial_json": json.dumps(args)}
             if name else {"type": "text_delta", "text": text})
    return (sse("message_start", {"message": message})
            + sse("content_block_start", {"index": 0, "content_block": block})
            + sse("content_block_delta", {"index": 0, "delta": delta})
            + sse("content_block_stop", {"index": 0})
            + sse("message_delta", {"delta": {"stop_reason": "tool_use" if name else "end_turn", "stop_sequence": None},
                                    "usage": {"output_tokens": 1}})
            + sse("message_stop", {}))


def pi_stream(name, args, text, model, round_no):
    delta = {"role": "assistant"}
    if name:
        delta["tool_calls"] = [{"index": 0, "id": f"call_fixture_{round_no}", "type": "function",
                                "function": {"name": name, "arguments": json.dumps(args)}}]
    else:
        delta["content"] = text
    base = {"id": f"chatcmpl_fixture_{round_no}", "object": "chat.completion.chunk", "created": 1, "model": model}
    chunks = [dict(base, choices=[{"index": 0, "delta": delta, "finish_reason": None}]),
              dict(base, choices=[{"index": 0, "delta": {}, "finish_reason": "tool_calls" if name else "stop"}])]
    return "".join(f"data: {json.dumps(chunk)}\n\n" for chunk in chunks) + "data: [DONE]\n\n"


def request_view(engine, body):
    tools = []
    for declaration in body.get("tools", []):
        if declaration.get("type") == "namespace":
            tools.extend(f'{declaration["name"]}__{tool["name"]}' for tool in declaration["tools"])
        else:
            function = declaration.get("function", declaration)
            if "name" in function:
                tools.append(function["name"])
    if engine == "codex":
        results = [row["output"] for row in body.get("input", []) if row.get("type") == "function_call_output"]
    elif engine == "claude":
        results = [row for msg in body.get("messages", []) for row in msg.get("content", [])
                   if isinstance(row, dict) and row.get("type") == "tool_result"]
    else:
        results = [msg.get("content") for msg in body.get("messages", []) if msg.get("role") == "tool"]
    return tools, results


class ModelFixture(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, engine, evidence, concurrent):
        self.engine = engine
        self.evidence = evidence
        self.concurrent = concurrent
        self.requests = []
        super().__init__(("127.0.0.1", 0), ModelRequest)


class ModelRequest(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        self.send_error(404)

    def do_POST(self):
        server = self.server
        route = self.path.split("?", 1)[0]
        expected_route = {"codex": "/v1/responses", "claude": "/v1/messages", "pi": "/v1/chat/completions"}[server.engine]
        if route != expected_route:
            self.send_error(404)
            return
        try:
            payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            tools, results = request_view(server.engine, payload)
            invoked = [row["next_call"] for row in server.requests]
            targets = [name for name in tools if GODOT.fullmatch(name)]
            called = any(name and GODOT.fullmatch(name) for name in invoked)
            if called:
                name, args, output = None, {}, json.dumps(results, ensure_ascii=False)
            elif targets:
                name, args, output = targets[0], {}, None
            elif server.engine == "pi" and "tool_search" in tools and "tool_search" not in invoked:
                name, args, output = "tool_search", {"query": "get_godot_version"}, None
            else:
                name, args, output = None, {}, ABSENT
            record = {"at": time.time(), "tools": tools, "next_call": name, "tool_results": results}
            server.requests.append(record)
            with server.evidence.open("a") as out:
                out.write(json.dumps(record, ensure_ascii=False) + "\n")
            if server.concurrent and len(server.requests) == 1:
                server.concurrent.wait(timeout=10)
            model = payload["model"]
            if server.engine == "claude":
                stream = claude_stream(name, args, output, model)
            else:
                encode = codex_stream if server.engine == "codex" else pi_stream
                stream = encode(name, args, output, model, len(server.requests))
            data = stream.encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        except (ValueError, KeyError, BrokenPipeError, TypeError, threading.BrokenBarrierError) as error:
            with server.evidence.open("a") as out:
                out.write(json.dumps({"fixture_error": str(error)}) + "\n")
            self.send_error(500)


def dump(file, value):
    file.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n")


def tool_exec_evidence(trace, binary, requests, version):
    godot_exec = re.compile(rf'\b(\d+\.\d+) execve\("{re.escape(str(binary))}", \[.*?"--version"\]')
    executed = [float(at) for at in godot_exec.findall(trace)]
    calls = [row for row in requests if row["next_call"] and GODOT.fullmatch(row["next_call"])]
    results = [row for row in requests if version in json.dumps(row["tool_results"])]
    during_call = [at for at in executed if calls and results and calls[0]["at"] <= at <= results[0]["at"]]
    return {"calls": [row["next_call"] for row in calls], "version_execs": len(executed),
            "version_execs_during_call": len(during_call), "version_in_result": bool(results)}


def write_native_config(home, engine, project, base, rules):
    quote = json.dumps
    if engine == "codex":
        config = home / ".codex"
        config.mkdir(exist_ok=True)
        guide = config / "AGENTS.md"
        if rules and not guide.is_symlink():
            guide.symlink_to(rules)
        (config / "config.toml").write_text(
            'model_provider = "acmfixture"\nmodel = "gpt-5.4"\ncheck_for_update_on_startup = false\n'
            'approval_policy = "on-request"\nsandbox_mode = "read-only"\n'
            '[model_providers.acmfixture]\nname = "ACM Loopback Fixture"\nwire_api = "responses"\n'
            f'base_url = {quote(base + "/v1")}\n'
            f'[projects.{quote(str(project))}]\ntrust_level = "trusted"\n')
    if engine == "pi":
        config = home / ".pi/agent"
        config.mkdir(parents=True, exist_ok=True)
        dump(config / "models.json", {"providers": {"acmfixture": {
            "baseUrl": base + "/v1", "api": "openai-completions", "apiKey": "loopback-placeholder",
            "models": [{"id": "acm-fixture", "name": "ACM Loopback Fixture", "contextWindow": 32000,
                        "maxTokens": 256, "reasoning": False, "input": ["text"]}]}}})


def launch(command, project, env):
    launched = time.time()
    with subprocess.Popen(command, cwd=project, env=env, text=True, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True) as process:
        try:
            out, err = process.communicate(timeout=40)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            out, err = process.communicate()
        return {"argv": command, "pid": process.pid, "started": launched, "ended": time.time(),
                "returncode": process.returncode}, out, err


def launch_codex(command, project, env, selected):
    helper = Path(__file__).with_name("codex-hook-workflow-probe.py")
    rpc_module = runpy.run_path(str(helper))
    started = time.time()
    with rpc_module["Rpc"](command, project, env) as rpc:
        thread = rpc.call("thread/start", {"cwd": str(project), "sandbox": "read-only", "approvalPolicy": "on-request",
                                           "ephemeral": True})["thread"]["id"]
        if selected:
            ready = rpc.until(lambda row: row.get("method") == "mcpServer/startupStatus/updated" and
                              row["params"]["threadId"] == thread and row["params"]["name"] == "godot-editor" and
                              row["params"]["status"] != "starting")
            if ready["params"]["status"] != "ready":
                raise RuntimeError(ready)
        turn = rpc_module["send_turn"](rpc, thread, PROMPT)
        approved = False
        while True:
            end = rpc.until(lambda row: (row.get("method") == "turn/completed" and row["params"]["turn"]["id"] == turn)
                            or ("id" in row and "method" in row))
            if end["method"] == "turn/completed":
                break
            params = end["params"]
            meta = params.get("_meta") or {}
            allowed = (not approved and end["method"] == "mcpServer/elicitation/request" and params.get("mode") == "form"
                       and params.get("threadId") == thread and params.get("turnId") == turn
                       and params.get("serverName") == "godot-editor" and meta.get("codex_approval_kind") == "mcp_tool_call"
                       and meta.get("tool_name") == "get_godot_version" and meta.get("tool_params") == {})
            if not allowed:
                break
            rpc.send({"id": end["id"], "result": {"action": "accept", "content": {}, "_meta": None}})
            approved = True
        code = int(end.get("params", {}).get("turn", {}).get("status") != "completed")
    result = {"argv": command, "pid": rpc.proc.pid, "started": started, "ended": time.time(), "returncode": code}
    return result, "".join(json.dumps(row) + "\n" for row in rpc.seen), ""


def run_case(spec, project, home, engine, label, selected, repeated=False, concurrent=None):
    case = spec.evidence / f"{engine}-{label}"
    case.mkdir()
    with ModelFixture(engine, case / "model.jsonl", concurrent) as server:
        reader = threading.Thread(target=server.serve_forever, daemon=True)
        reader.start()
        try:
            base = f"http://127.0.0.1:{server.server_port}"
            home.mkdir(exist_ok=True)
            write_native_config(home, engine, project, base, spec.rules)
            temp = home / "tmp"
            temp.mkdir(exist_ok=True)
            env = {"HOME": str(home), "PATH": spec.path, "TMPDIR": str(temp), "LANG": "C.UTF-8", "TERM": "dumb",
                   "XDG_CONFIG_HOME": str(home / ".config"), "XDG_DATA_HOME": str(home / ".local/share"),
                   "XDG_CACHE_HOME": str(home / ".cache"), "ACM_CONFIG_DIR": str(spec.policy),
                   "ACM_DEVICE_FILE": str(spec.device), "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1",
                   "http_proxy": "http://127.0.0.1:1", "https_proxy": "http://127.0.0.1:1", "no_proxy": "127.0.0.1,localhost",
                   "HTTP_PROXY": "http://127.0.0.1:1", "HTTPS_PROXY": "http://127.0.0.1:1", "NO_PROXY": "127.0.0.1,localhost",
                   "DISABLE_TELEMETRY": "1", "DISABLE_AUTOUPDATER": "1", "PI_SKIP_VERSION_CHECK": "1",
                   "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1", "ENABLE_TOOL_SEARCH": "false"}
            if engine == "claude":
                env.update(ANTHROPIC_BASE_URL=base, ANTHROPIC_API_KEY="loopback-placeholder")
            native = {
                "codex": ["app-server", "--listen", "stdio://"],
                "claude": ["--print", "--output-format", "stream-json", "--verbose", "--no-session-persistence",
                           "--model", "sonnet", "--tools", "", "--allowedTools",
                           "mcp__godot-editor__get_godot_version,mcp__godot_editor__get_godot_version", "--", PROMPT],
                "pi": ["--mode", "json", "--no-session", "--provider", "acmfixture", "--model", "acm-fixture", "--", PROMPT],
            }[engine]
            names = ["--env", "godot,godot" if repeated else "godot"] if selected else []
            prefix = [spec.acm, *names]
            preview = subprocess.run([spec.acm, "preview", *names, "--engine", engine, "--json", "--", *native],
                                     cwd=project, env=env, text=True, capture_output=True, timeout=12)
            (case / "preview.json").write_text(preview.stdout)
            (case / "preview.stderr").write_text(preview.stderr)
            trace = case / "exec.log"
            command = [spec.strace, "-f", "-ttt", "-e", "trace=execve,execveat,connect", "-s", "300", "-o", str(trace),
                       *prefix, "--", engine, *native]
            if engine == "codex":
                result, out, err = launch_codex(command, project, env, selected)
            else:
                result, out, err = launch(command, project, env)
            if engine == "pi":
                out = "".join(line + "\n" for line in out.splitlines()
                              if json.loads(line).get("message", {}).get("role") != "system")
            result.update(engine=engine, label=label, selected=selected, repeated=repeated, preview_code=preview.returncode)
            (case / "stdout.jsonl").write_text(out)
            (case / "stderr.log").write_text(err)
            launched = trace.read_text(errors="replace")
            connections = [line for line in launched.splitlines() if "sa_family=AF_INET" in line]
            result.update(tool_exec_evidence(launched, spec.godot, server.requests, spec.godot_version),
                          model_requests=len(server.requests), native_server_execs=launched.count(f'execve("{spec.mcp}",'),
                          observed_ip_connections_loopback=all('"127.0.0.1"' in line or '"::1"' in line for line in connections),
                          first_model_request=server.requests[0]["at"] if server.requests else None)
            declared = [sum(1 for name in row["tools"] if GODOT.fullmatch(name)) for row in server.requests]
            result["max_target_declarations"] = max(declared, default=0)
            calls = result["calls"]
            result["passed"] = (result["returncode"] == 0 and preview.returncode == 0 and result["model_requests"] > 0
                                and result["observed_ip_connections_loopback"]
                                and ((len(calls) == 1 and max(declared) == 1 and result["version_in_result"]
                                      and result["native_server_execs"] == 1 and result["version_execs_during_call"] == 1)
                                     if selected else (not calls and not any(declared) and not result["native_server_execs"]
                                                       and not result["version_execs"] and ABSENT in out)))
            dump(case / "result.json", result)
            print(engine, label, result["passed"], result["returncode"], calls, result["native_server_execs"], flush=True)
            return result
        finally:
            server.shutdown()
            reader.join()


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    user_home = Path.home()
    parser.add_argument("--evidence", type=Path, required=True)
    parser.add_argument("--engine", choices=["codex", "claude", "pi"], action="append")
    parser.add_argument("--smoke", action="store_true")
    parser.add_argument("--policy", type=Path, default=user_home / ".agents/acm")
    parser.add_argument("--device", type=Path, default=user_home / ".config/acm/device.toml")
    parser.add_argument("--godot", type=Path, help="Engine binary referenced by the installed stdio launcher")
    args = parser.parse_args()
    if any(Path(path).exists() for path in ["/etc/codex", "/etc/claude-code"]):
        parser.error("Run on a Linux host without machine-wide Codex or Claude overlays")
    executables = {name: shutil.which(name) for name in ["acm", "strace", "node", "codex", "claude", "pi"]}
    missing = [name for name, entry in executables.items() if not entry]
    if missing:
        parser.error(f'Required executables missing: {", ".join(missing)}')
    args.evidence = args.evidence.resolve()
    args.acm, args.strace = executables["acm"], executables["strace"]
    engines = args.engine or ["codex", "claude", "pi"]
    native_path = [str(Path(executables[name]).parent) for name in ["node", "pi", "codex", "claude"]]
    args.path = os.pathsep.join(dict.fromkeys([*native_path, "/usr/bin", "/bin"]))
    roots = tomllib.loads(args.device.read_text())["roots"]
    mcp_root = Path(roots["mcp"])
    rules_file = tomllib.loads((args.policy / "config.toml").read_text()).get("rules", {}).get("file")
    args.rules = Path(roots["rules"]) / rules_file if rules_file and "rules" in roots else None
    args.mcp = Path(tomllib.loads((mcp_root / "config.toml").read_text())["mcp_servers"]["godot-editor"]["command"])
    if args.godot is None:
        candidates = list(args.mcp.parent.glob("Godot*_linux.x86_64"))
        if len(candidates) != 1:
            parser.error("Specify --godot when the stdio launcher's directory does not identify one engine binary")
        args.godot = candidates[0]
    args.godot = args.godot.resolve(strict=True)
    args.evidence.mkdir(parents=True, exist_ok=False)
    with tempfile.TemporaryDirectory(prefix="acm-godot-live-") as directory:
        work = Path(directory)
        project = work / "project"
        project.mkdir()
        fixture = project / "project.godot"
        fixture.write_text('config_version=5\n\n[application]\nconfig/name="ACM Godot Live Probe"\n')
        fixture_bytes = fixture.read_bytes()
        args.godot_version = subprocess.check_output([args.godot, "--version"], cwd=project, text=True,
                                                     env={"HOME": str(work), "PATH": "/usr/bin:/bin"}).strip()
        dump(args.evidence / "inputs.json", {"acm": args.acm, "policy": str(args.policy.resolve()), "device": str(args.device),
                                             "mcp": str(args.mcp), "godot": str(args.godot), "version": args.godot_version,
                                             "project": str(project), "sha256": hashlib.sha256(fixture_bytes).hexdigest()})
        verified = []
        for engine in engines:
            home = work / f"{engine}-home"
            verified.append(run_case(args, project, home, engine, "selected", True))
            if not args.smoke:
                verified.append(run_case(args, project, home, engine, "switched-off", False))
                barrier = threading.Barrier(2)
                with ThreadPoolExecutor(max_workers=2) as pool:
                    chosen = pool.submit(run_case, args, project, home, engine, "restored-repeated", True, True, barrier)
                    absent = pool.submit(run_case, args, project, work / f"{engine}-parallel", engine, "parallel-off", False, False, barrier)
                    pair = [chosen.result(), absent.result()]
                    assert max(row["started"] for row in pair) < min(row["ended"] for row in pair)
                    verified.extend(pair)
        unchanged = not (set(project.iterdir()) - {fixture}) and fixture.read_bytes() == fixture_bytes
        dump(args.evidence / "summary.json", {"project_unchanged": unchanged, "results": verified})
    return int(not (unchanged and all(row["passed"] for row in verified)))


if __name__ == "__main__":
    raise SystemExit(main())
