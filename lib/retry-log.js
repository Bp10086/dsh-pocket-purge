// 重试事件环形缓冲 —— 让"这一轮到底有没有重试"变成看得见的东西。
//
// 为什么需要：onEvent 原先只往 console 打一行 JSON。开发时能看，用起来等于没有。
// 结果是 audit.jsonl 里 attempt>0 的行极少，却没人能回答"重试到底触发过没有"——
// 一套可能从未被执行的机制，被当成在工作。
//
// 这里存最近 N 条，面板轮询 /api?events=1 就能看到：
//   · 每次重试发生在哪个模型、什么温度、用了哪支臂、结果是什么
//   · 一条都没有 = 重试从未触发（这本身就是最有价值的诊断）
const CAP = 200;

export class RetryLog {
  constructor(cap = CAP) {
    this.cap = cap;
    this.rows = [];
    this.counts = { total: 0, byOutcome: {}, byArm: {}, attempts: {} };
  }

  /** 记一条。e 来自 engine.js 的 emit()。 */
  push(e) {
    if (!e || typeof e !== "object") return;
    const row = {
      at: new Date().toISOString(),
      attempt: e.attempt ?? null,
      outcome: e.outcome ?? null,
      arm: e.arm ?? null,
      final: e.final === true,
      model: e.model || "",
      temperature: e.temperature ?? null,
    };
    this.rows.push(row);
    if (this.rows.length > this.cap) this.rows.shift();

    this.counts.total += 1;
    const bump = (m, k) => { const key = String(k ?? "(none)"); m[key] = (m[key] || 0) + 1; };
    bump(this.counts.byOutcome, row.outcome);
    if (row.arm) bump(this.counts.byArm, row.arm);
    bump(this.counts.attempts, row.attempt);
  }

  /** 面板用的快照。 */
  snapshot({ limit = 50 } = {}) {
    const n = Math.max(1, Math.min(this.cap, Number(limit) || 50));
    return {
      cap: this.cap,
      total: this.counts.total,
      // 重试真正发生的次数：attempt > 0 的条目数。0 = 这套机制从未被触发。
      retried: this.rows.filter((r) => Number(r.attempt) > 0).length,
      byOutcome: { ...this.counts.byOutcome },
      byArm: { ...this.counts.byArm },
      attempts: { ...this.counts.attempts },
      rows: this.rows.slice(-n),
    };
  }

  clear() {
    this.rows = [];
    this.counts = { total: 0, byOutcome: {}, byArm: {}, attempts: {} };
  }
}

/** 进程级单例：hook 写、HTTP 读，两边不共享引用会各看各的。 */
export const retryLog = new RetryLog();
