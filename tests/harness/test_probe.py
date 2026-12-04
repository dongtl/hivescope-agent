import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class ProbeTests(unittest.TestCase):
    def test_probe_reports_installed_versions_without_env_values(self):
        root = Path(__file__).resolve().parents[2]
        with tempfile.TemporaryDirectory(prefix='hivescope-probe-') as folder:
            output = Path(folder) / 'probe.json'
            result = subprocess.run(
                [sys.executable, '-B', str(root / 'scripts' / 'probe-harness.py'), '--output', str(output)],
                capture_output=True, text=True, encoding='utf-8',
                env={**os.environ, 'DEEPSEEK_API_KEY': 'probe-secret-never-export', 'PYTHONUTF8': '1'},
                timeout=15,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            report = json.loads(output.read_text(encoding='utf-8'))
            self.assertEqual(report['sdkVersion'], '0.2.2rc2')
            self.assertEqual(report['runtimeVersion'], '0.2.2rc2')
            self.assertIn('session_id', report['api']['run'])
            self.assertEqual(report['nativeMappings']['resume']['method'], 'session/resume')
            self.assertFalse(report['capabilitiesVerified'])
            self.assertNotIn('probe-secret-never-export', output.read_text(encoding='utf-8') + result.stdout)


if __name__ == '__main__':
    unittest.main()
