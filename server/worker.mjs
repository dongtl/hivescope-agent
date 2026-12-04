import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runHarness } from './harness.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { workflow } from './workflows.mjs';
import { localCoordination } from './coordination.mjs';

const send = (message) => {
  if (process.connected) process.send(message);
};
const beat = setInterval(() => send({ type: 'beat' }), 1000);
let helper;
let pendingPermit;
function waitForModel(job) {
  return new Promise((resolve) => {
    pendingPermit = { task: job.task, attempt: job.attempt, resolve };
    send({ type: 'model.request', task: job.task, attempt: job.attempt });
  });
}

async function execute(job) {
  try {
    await mkdir(job.folder, { recursive: true });
    await writeFile(
      join(job.folder, 'input.json'),
      JSON.stringify(job.input, null, 2),
    );
    if (job.conversation?.length)
      await writeFile(
        join(job.folder, 'conversation.json'),
        JSON.stringify(job.conversation, null, 2),
      );
    send({
      type: 'progress',
      readCount: job.conversation?.length || 0,
      task: job.task,
      attempt: job.attempt,
      message: '已读取本次任务的输入',
    });
    if (job.mode === 'harness') await waitForModel(job);
    const candidate =
      job.mode === 'harness'
        ? await runHarness(job, {
            onMetrics(metrics) {
              send({
                type: 'model.metrics',
                task: job.task,
                attempt: job.attempt,
                metrics,
              });
            },
            onSpawn(proc) {
              helper = proc;
              send({ type: 'helper', pid: proc.pid });
            },
          })
        : job.kind === 'coordination'
          ? localCoordination(job.input)
          : workflow(job.workflow).local(job.kind, job.input, job.conversation);
    const adapter = workflow(job.workflow);
    const result = adapter.accept
      ? adapter.accept(job.kind, job.input, candidate)
      : candidate;
    helper = undefined;
    if (job.mode === 'local') await delay(job.pace);
    await writeFile(
      join(job.folder, 'output.json'),
      JSON.stringify(result, null, 2),
    );
    send({ type: 'done', task: job.task, attempt: job.attempt, result });
  } catch (error) {
    send({
      type: 'failed',
      task: job.task,
      attempt: job.attempt,
      message: error.message,
    });
  }
}
process.on('message', (job) => {
  if (
    job.op === 'model.permit' &&
    pendingPermit?.task === job.task &&
    pendingPermit.attempt === job.attempt
  ) {
    const { resolve } = pendingPermit;
    pendingPermit = null;
    resolve();
  } else if (job.op === 'work') void execute(job);
});
process.on('disconnect', () => {
  clearInterval(beat);
  if (helper) helper.kill();
  process.exit(0);
});
send({ type: 'beat' });
