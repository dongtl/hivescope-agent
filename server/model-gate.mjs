export class ModelGate {
  constructor(limit = 8) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 64)
      throw Error('模型并发应为 1 至 64');
    this.limit = limit;
    this.active = new Map();
    this.queue = [];
    this.closed = false;
    this.interactiveStreak = 0;
  }
  acquire(key, { signal, runId, priority = 'background' } = {}) {
    return new Promise((resolve, reject) => {
      if (this.closed || signal?.aborted) {
        reject(new DOMException('模型调用已取消', 'AbortError'));
        return;
      }
      if (this.active.has(key) || this.queue.some((item) => item.key === key)) {
        reject(Error('模型调用编号重复'));
        return;
      }
      const item = {
        key,
        priority,
        runId,
        resolve,
        reject,
        signal,
        queuedAt: Date.now(),
      };
      item.cancel = () => {
        const index = this.queue.indexOf(item);
        if (index >= 0) {
          this.queue.splice(index, 1);
          signal?.removeEventListener('abort', item.cancel);
          reject(new DOMException('模型调用已取消', 'AbortError'));
        }
      };
      signal?.addEventListener('abort', item.cancel, { once: true });
      this.queue.push(item);
      this.drain();
    });
  }
  drain() {
    while (!this.closed && this.active.size < this.limit && this.queue.length) {
      const background = this.queue.findIndex(item => item.priority !== 'interactive');
      const interactive = this.queue.findIndex(item => item.priority === 'interactive');
      let index = 0;
      if (interactive >= 0 && (background < 0 || this.interactiveStreak < 3)) index = interactive;
      else if (background >= 0) index = background;
      const [item] = this.queue.splice(index, 1);
      if (item.priority === 'interactive' && background >= 0) this.interactiveStreak++;
      else this.interactiveStreak = 0;
      item.signal?.removeEventListener('abort', item.cancel);
      this.active.set(item.key, item);
      let released = false;
      item.resolve({
        waitMs: Date.now() - item.queuedAt,
        release: () => {
          if (released) return;
          released = true;
          this.active.delete(item.key);
          this.drain();
        },
      });
    }
  }
  counts(runId) {
    const match = (item) => runId === undefined || item.runId === runId;
    return {
      active: [...this.active.values()].filter(match).length,
      queued: this.queue.filter(match).length,
      limit: this.limit,
    };
  }
  close() {
    this.closed = true;
    for (const item of this.queue.splice(0)) {
      item.signal?.removeEventListener('abort', item.cancel);
      item.reject(new DOMException('模型调度已关闭', 'AbortError'));
    }
  }
}
