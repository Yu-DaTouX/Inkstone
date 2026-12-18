"""Harbor installed agent for Inkstone (headless mode).

Usage:
  PYTHONPATH=integrations/harbor harbor run --dataset terminal-bench@2.0 \
    -a inkstone_agent:InkstoneAgent -m anthropic/<model> \
    --ak bundle_url=https://.../inkstone-linux-x64.tar.gz

See README.md in this directory.
"""

from __future__ import annotations

import base64
import json
import os
import shlex
from pathlib import Path

from harbor.agents.installed.base import BaseInstalledAgent
from harbor.models.agent.context import AgentContext

INSTALL_DIR = "/opt/inkstone"
RUNNER = f"{INSTALL_DIR}/resources/headless/inkstone-run"
BUNDLE_IN_CONTAINER = "/tmp/inkstone-linux-x64.tar.gz"

# Shared libraries Electron needs even with --ozone-platform=headless (Debian/Ubuntu names).
APT_PACKAGES = [
    "ca-certificates", "curl", "git", "tar", "gzip",
    "libnss3", "libgbm1", "libasound2", "libatk1.0-0", "libatk-bridge2.0-0",
    "libcups2", "libdrm2", "libgtk-3-0", "libxkbcommon0", "libxcomposite1",
    "libxdamage1", "libxrandr2", "libpango-1.0-0", "libcairo2",
]

# Provider credentials are forwarded only when they are set on the Harbor host.
KEY_SUFFIXES = ("_API_KEY", "_AUTH_TOKEN", "_BASE_URL")


class InkstoneAgent(BaseInstalledAgent):
    def __init__(
        self,
        *args,
        bundle_url: str | None = None,
        bundle_path: str | None = None,
        permission_mode: str | None = None,
        thinking: str | None = None,
        timeout_sec: int | float | None = None,
        **kwargs,
    ):
        super().__init__(*args, **kwargs)
        self._bundle_url = bundle_url or os.environ.get("INKSTONE_BUNDLE_URL")
        self._bundle_path = bundle_path or os.environ.get("INKSTONE_BUNDLE_PATH")
        self._permission_mode = permission_mode
        self._thinking = thinking
        self._timeout_sec = float(timeout_sec) if timeout_sec else None

    @staticmethod
    def name() -> str:
        return "inkstone"

    async def install(self, environment) -> None:
        apt = " ".join(APT_PACKAGES)
        await self.exec_as_root(
            environment,
            command=(
                "if command -v apt-get >/dev/null 2>&1; then "
                "export DEBIAN_FRONTEND=noninteractive; "
                "(apt-get update -qq && apt-get install -y -qq --no-install-recommends "
                f"{apt}) || "
                # libasound2 was renamed on newer Ubuntu.
                f"apt-get install -y -qq --no-install-recommends {apt.replace('libasound2 ', 'libasound2t64 ')}; "
                "else echo 'inkstone: no apt-get, assuming Electron libraries are present' >&2; fi"
            ),
        )
        if self._bundle_path:
            upload = getattr(environment, "upload_file", None)
            if upload is None:
                raise RuntimeError("this Harbor environment cannot upload files; use bundle_url instead")
            await upload(self._bundle_path, BUNDLE_IN_CONTAINER)
            fetch = "true"
        elif self._bundle_url:
            fetch = f"curl -fsSL {shlex.quote(self._bundle_url)} -o {BUNDLE_IN_CONTAINER}"
        else:
            raise RuntimeError("set bundle_url (or bundle_path) to an inkstone-linux-x64.tar.gz")
        await self.exec_as_root(
            environment,
            command=(
                f"set -e; {fetch}; rm -rf {INSTALL_DIR}; mkdir -p {INSTALL_DIR}; "
                f"tar -xzf {BUNDLE_IN_CONTAINER} -C {INSTALL_DIR} --strip-components=1; "
                f"chmod +x {RUNNER} {INSTALL_DIR}/inkstone; rm -f {BUNDLE_IN_CONTAINER}"
            ),
        )

    def _task(self, out_dir: str) -> dict:
        task: dict = {"promptFile": "prompt.txt", "cwd": "__CWD__", "outDir": out_dir}
        if self.model_name:
            task["model"] = self.model_name
        if self._thinking:
            task["thinking"] = self._thinking
        if self._permission_mode:
            task["permissionMode"] = self._permission_mode
        if self._timeout_sec:
            task["timeoutSec"] = self._timeout_sec
        return task

    def _forwarded_env(self) -> dict[str, str]:
        # --ae values are injected by Harbor's Trial for every exec; only host credentials are added here.
        return {k: v for k, v in os.environ.items() if k.endswith(KEY_SUFFIXES) and v and k not in self._extra_env}

    async def run(self, instruction: str, environment, context: AgentContext) -> None:
        logs = str(self.environment_logs_dir)
        task_dir = f"{logs}/task"
        prompt_b64 = base64.b64encode(instruction.encode("utf-8")).decode("ascii")
        task_json = json.dumps(self._task(f"{logs}/out"))
        command = (
            f"set -e; mkdir -p {task_dir}; cwd=$(pwd); "
            f"printf %s {prompt_b64} | base64 -d > {task_dir}/prompt.txt; "
            f"printf %s {shlex.quote(task_json)} | sed \"s#__CWD__#$cwd#\" > {task_dir}/task.json; "
            f"set +e; INKSTONE_STATE_DIR={logs}/state {RUNNER} {task_dir}/task.json; code=$?; "
            # Exit 1 (model gave up) and 124 (timeout) are task outcomes for the verifier to score;
            # only 2 means Inkstone itself could not run.
            f"echo inkstone-exit=$code; [ $code -ne 2 ]"
        )
        await self.exec_as_agent(environment, command=command, env=self._forwarded_env())

    def populate_context_post_run(self, context: AgentContext) -> None:
        result_file = Path(self.logs_dir) / "out" / "result.json"
        if not result_file.exists():
            return
        result = json.loads(result_file.read_text(encoding="utf-8"))
        tokens = (result.get("stats") or {}).get("tokens") or {}
        cost = (result.get("stats") or {}).get("cost")
        if isinstance(tokens.get("input"), int):
            context.n_input_tokens = tokens["input"] + int(tokens.get("cacheRead") or 0)
            context.n_cache_tokens = int(tokens.get("cacheRead") or 0)
        if isinstance(tokens.get("output"), int):
            context.n_output_tokens = tokens["output"]
        if isinstance(cost, (int, float)):
            context.cost_usd = float(cost)
        context.metadata = {
            **(context.metadata or {}),
            "inkstone_status": result.get("status"),
            "inkstone_session": result.get("sessionId"),
            "inkstone_errors": result.get("errors"),
        }
