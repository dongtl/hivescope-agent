"""Inspect the installed SDK; optional native handshake makes no model request."""
import argparse
from dataclasses import fields
from importlib.metadata import version
import inspect
import json
import os
from pathlib import Path
import platform

from deepseek_harness import DeepSeekHarness, DeepSeekHarnessConfig, HarnessClient


def collect_probe():
    api = {name: str(inspect.signature(getattr(DeepSeekHarness, name)))
           for name in ('run', 'start_session', 'resume_session', 'close')}
    # Read the installed implementation, not a possibly newer web reference.
    resume_source = inspect.getsource(HarnessClient.resume_session)
    return {
        'sdkVersion': version('deepseek-harness-sdk'),
        'runtimeVersion': version('deepseek-harness-runtime-bin'),
        'platform': platform.system(),
        'api': api,
        'configFields': [item.name for item in fields(DeepSeekHarnessConfig)],
        'nativeMappings': {
            'resume': {'method': 'session/resume' if 'session/resume' in resume_source else None,
                       'evidence': 'installed SDK source', 'verified': False},
            'input': {'method': 'session/query', 'evidence': 'installed SDK source', 'verified': False},
            'toolBridge': {'status': 'blocked', 'reason': 'Scoped MCP/profile integration not yet exercised'},
            'interrupt': {'status': 'blocked', 'reason': 'Native cancellation receipt not yet exercised'},
            'spawnPolicy': {'status': 'blocked', 'reason': 'Advertised tool inventory not yet exercised'},
        },
        'initialization': {'status': 'not_run'},
        'capabilitiesVerified': False,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--initialize', action='store_true')
    args = parser.parse_args()
    output = args.output.resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    report = collect_probe()
    if args.initialize:
        workspace = output.parent / 'probe-workspace'
        workspace.mkdir(exist_ok=True)
        options = dict(cwd=str(workspace), dsh_home=str(output.parent / 'probe-home'),
                       profile='sdk-minimal', api_key='probe-no-model-request',
                       base_url='http://127.0.0.1:9/v1', initialize_timeout_seconds=15)
        if os.name == 'nt':
            options['runtime_cwd'] = 'C:/'
        try:
            with DeepSeekHarness(**options) as harness:
                cwd = harness.client.get_working_directory('hivescope-capability-probe')
                report['initialization'] = {'status': 'pass', 'cwdMatches': Path(cwd).resolve() == workspace}
        except Exception as error:
            report['initialization'] = {'status': 'blocked', 'errorType': type(error).__name__, 'message': str(error)[:1200]}
    rendered = json.dumps(report, ensure_ascii=False, indent=2)
    output.write_text(rendered + '\n', encoding='utf-8')
    print(rendered)
    return 2 if report['initialization']['status'] == 'blocked' else 0


if __name__ == '__main__':
    raise SystemExit(main())
