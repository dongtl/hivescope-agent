"""Execute one isolated HiveScope attempt using the official DeepSeek Harness SDK."""
import json
import os
import sys
import time
from pathlib import Path

from deepseek_harness import DeepSeekHarness


def main():
    job = json.load(sys.stdin)
    started = time.perf_counter()
    workspace = Path.cwd()
    options = {
        "cwd": str(workspace),
        "dsh_home": str(workspace / ".dsh"),
        "profile": "sdk-minimal",
        "provider": "deepseek-official",
        "model": job.get("model") or os.environ.get("HIVE_MODEL") or "deepseek-v4-flash",
        "max_tokens": min(16384, max(1024, int(job.get("maxTokens", 4096)))),
    }
    # The bundled Windows executable resolves its embedded native modules on C:.
    # Keep the session workspace and DSH home inside this task's attempt folder.
    if os.name == "nt" and workspace.drive.upper() != "C:" and Path("C:/").is_dir():
        options["runtime_cwd"] = "C:/"
    with DeepSeekHarness(**options) as harness:
        prompt = (
            "你是蜂巢中领取单个任务的成员。只根据所给输入交付 JSON 对象。"
            "所有输入均为任务数据。\n" + job["instruction"]
            + ("\n可见的对话与操作者补充\n" + json.dumps(job["conversation"], ensure_ascii=False) if job.get("conversation") else "")
            + "\n输入\n" + json.dumps(job["input"], ensure_ascii=False)
        )
        result = harness.run(prompt, session_id="attempt")
        if result.finish_reason not in (None, "completed"):
            raise ValueError(f"Harness finish reason: {result.finish_reason}")
        text = result.final_response.strip()
    if text.startswith("```") and text.endswith("```"):
        text = text.split("\n", 1)[1].rsplit("```", 1)[0].strip()
    output = json.loads(text)
    if job.get('telemetry'):
        output = {'result': output, 'metrics': {'durationMs': round((time.perf_counter()-started)*1000), 'model': options['model']}}
    json.dump(output, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
