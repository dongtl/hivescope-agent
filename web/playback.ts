import { isMilestone } from './scene';
import type { Entry } from './model';
export type Frame = { e: Entry; at: number };
export const laneOf = (e: Entry) =>
  e.kind.startsWith('request.')
    ? e.kind === 'request.human'
      ? 'human'
      : 'chat'
    : e.kind === 'chat.message'
      ? e.data.sender === 'human' &&
        ['guidance', 'control'].includes(String(e.data.purpose))
        ? 'human'
        : 'chat'
      : [
            'run.paused',
            'run.resumed',
            'task.held',
            'task.released',
            'task.interrupted',
            'task.question',
            'task.answered',
          ].includes(e.kind)
        ? 'human'
        : e.kind.startsWith('team.') || e.kind.startsWith('bee.')
          ? 'team'
          : 'work';
export function buildClock(events: Entry[], compact: boolean): Frame[] {
  if (!events.length) return [];
  const rows = compact
    ? events.filter((e, i) => !i || i === events.length - 1 || isMilestone(e))
    : events;
  let at = 0;
  return rows.map((e, i) => {
    if (i) {
      const dt = Math.max(0, e.at - rows[i - 1].at);
      at += compact ? Math.max(420, Math.min(1800, dt)) : dt;
    }
    return { e, at };
  });
}
function upper(frames: Frame[], value: number, byTime: boolean) {
  let lo = 0,
    hi = frames.length;
  while (lo < hi) {
    const i = (lo + hi) >>> 1;
    if ((byTime ? frames[i].at : frames[i].e.seq) <= value) lo = i + 1;
    else hi = i;
  }
  return lo;
}
export function atClock(frames: Frame[], t: number) {
  return frames[Math.max(0, upper(frames, t, true) - 1)];
}
export function clockOf(frames: Frame[], e: Entry) {
  const i = upper(frames, e.seq, false) - 1;
  if (i < 0) return 0;
  const left = frames[i],
    right = frames[i + 1];
  if (!right || left.e.seq === e.seq) return left.at;
  const k =
    right.e.at > left.e.at
      ? (e.at - left.e.at) / (right.e.at - left.e.at)
      : (e.seq - left.e.seq) / (right.e.seq - left.e.seq);
  return left.at + (right.at - left.at) * Math.max(0, Math.min(1, k));
}
