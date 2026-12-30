"""Beacon 互关工具。仅响应本会话工具调用，无轮询、模型调用或自动领取。"""
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import threading
import time


def _field(obj, name):
    return obj.get(name) if isinstance(obj, dict) else getattr(obj, name, None)


class RequestClock:
    """只保留请求边界和工具名。同一回复并发调用时只归给第一个匹配工具。"""
    def __init__(self):
        self.lock = threading.Lock()
        self.active = {}

    def start(self, session_id="", task_id="", api_request_id="", **_):
        if not session_id:
            return
        with self.lock:
            self.active.pop((session_id, task_id), None)
            if not api_request_id:
                return
            if len(self.active) >= 256:
                self.active.pop(next(iter(self.active)))
            self.active[session_id, task_id] = (api_request_id, None)

    def finish(self, session_id="", task_id="", api_request_id="", started_at=None,
               ended_at=None, assistant_message=None, **_):
        key = (session_id, task_id)
        with self.lock:
            if self.active.get(key) != (api_request_id, None):
                return
            self.active.pop(key)
            if not all(isinstance(v, (int, float)) and math.isfinite(v) for v in (started_at, ended_at)):
                return
            if not 0 < started_at <= ended_at <= time.time() + 0.1:
                return
            names = {_field(_field(call, "function"), "name") or _field(call, "name")
                     for call in (_field(assistant_message, "tool_calls") or [])}
            if names:
                self.active[key] = (api_request_id, (names, int(started_at * 1000), int(ended_at * 1000)))

    def take(self, session_id, task_id, name):
        entered = time.time_ns() // 1000000
        stamp = {"entered": entered}
        with self.lock:
            row = self.active.get((session_id, task_id))
            if row and row[1] and name in row[1][0]:
                _, start, end = self.active.pop((session_id, task_id))[1]
                if end <= entered and entered - start < 3600000:
                    stamp["model"] = {"start": start, "end": end}
        return stamp


def _handler(settings, clock, name):
    def call(args, session_id="", task_id="", turn_origin=None, **_):
        if not session_id or turn_origin:
            return '{"error":"需要原 Hermes 项目会话"}'
        stamp = clock.take(session_id, task_id, name)
        try:
            from tools.terminal_tool import tool_session_cwd
            cwd = Path(tool_session_cwd(task_id) or os.getcwd()).resolve(strict=True)
            node = settings.get("node") or shutil.which("node")
            if not node or not Path(node).is_absolute():
                raise RuntimeError("Node unavailable")
            request = {"method": "tools/call", "id": 1, "clock": stamp,
                       "params": {"name": name, "arguments": args}}
            proc = subprocess.run([node, settings["bridge"], settings["folder"], "Hermes",
                                   session_id, "--hermes-plugin"], cwd=cwd, shell=False,
                                  input=json.dumps(request) + "\n", text=True, encoding="utf-8",
                                  capture_output=True, timeout=690, check=True,
                                  creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            response = json.loads(proc.stdout)
            return response["result"]["content"][0]["text"]
        except Exception:
            return '{"error":"未取得 Beacon 回执。检查连接和原会话，先查 status 与 history，禁止重做写入。"}'
    return call


def register(ctx):
    settings = json.loads(Path(__file__).with_name("beacon.json").read_text(encoding="utf-8"))
    clock = RequestClock()
    ctx.register_hook("pre_api_request", clock.start)
    ctx.register_hook("post_api_request", clock.finish)
    for tool in settings["tools"]:
        name = tool["name"]
        ctx.register_tool(name=name, toolset="beacon", schema={
            "name": name, "description": tool["description"], "parameters": tool["inputSchema"]
        }, handler=_handler(settings, clock, name))
