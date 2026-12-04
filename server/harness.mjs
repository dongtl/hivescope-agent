import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function harnessPython() {
  const bundled = fileURLToPath(
    new URL(
      process.platform === 'win32'
        ? '../.venv/Scripts/python.exe'
        : '../.venv/bin/python',
      import.meta.url,
    ),
  );
  return (
    process.env.HIVE_HARNESS_PYTHON ||
    (existsSync(bundled) ? bundled : 'python')
  );
}
export function harnessConfiguration() {
  const model = process.env.HIVE_MODEL || 'deepseek-v4-flash';
  if (!process.env.DEEPSEEK_API_KEY?.trim())
    return {
      ready: false,
      model,
      issue: '请在项目 .env 中配置 DEEPSEEK_API_KEY，再重启服务。',
    };
  const available =
    spawnSync(harnessPython(), ['-B', '-c', 'import deepseek_harness'], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 4500,
    }).status === 0;
  return {
    ready: available,
    model,
    issue: available
      ? null
      : '请按项目说明安装 DeepSeek Harness Python SDK，再重启服务。',
  };
}
export function runHarness(
  job,
  { onSpawn = () => {}, onMetrics = () => {}, signal } = {},
) {
  return new Promise((resolve, reject) => {
    const bridge = new URL('./harness_bridge.py', import.meta.url);
    const proc = spawn(
      harnessPython(),
      ['-B', process.getBuiltinModule('node:url').fileURLToPath(bridge)],
      {
        cwd: job.folder,
        signal,
        timeout: 120000,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
        env: { ...process.env, PYTHONUTF8: '1' },
      },
    );
    onSpawn(proc);
    let output = '';
    proc.on('error', reject);
    proc.stdout.setEncoding('utf8').on('data', (chunk) => {
      output += chunk;
      if (output.length > 256000) {
        proc.kill();
        reject(Error('Harness 返回的交付物过大'));
      }
    });
    proc.on('close', (code) => {
      if (code !== 0)
        return reject(
          Error('DeepSeek Harness 执行失败，请检查服务端模型、凭据和 SDK 配置'),
        );
      try {
        const envelope = JSON.parse(output);
        onMetrics(envelope.metrics);
        resolve(envelope.result);
      } catch {
        reject(Error('Harness 未返回有效 JSON 交付物'));
      }
    });
    proc.stdin.on('error', reject);
    proc.stdin.end(
      JSON.stringify({ ...job, folder: undefined, telemetry: true }),
    );
  });
}
