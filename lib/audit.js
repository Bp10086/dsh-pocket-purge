// 审计：把破甲重试事件追加到 $DSH_HOME/dsh-purge/audit.jsonl，并能读回来做统计。
//
// v15：v14 的 readAudit() 是 `return []` 的桩，auditApiHandler 走的是内置模拟器，
// 面板上那些数字跟真实拒答毫无关系。现在读写都通了：写来自 engine.js 的每次重试，
// 读按 arm / model 聚合出"命中率"，这是调整臂顺序唯一的事实依据。
import fs from "node:fs";
import path from "node:path";

function auditDir() {
  const home = process.env.DSH_HOME || path.join(process.env.HOME || process.env.USERPROFILE || ".", ".dsh");
  return path.join(home, "dsh-purge");
}

export function auditPath() {
  return path.join(auditDir(), "audit.jsonl");
}

/** 老记录里一条重试链允许的最大静默：超过就认为上次请求被中断、这是新的一轮。 */
const CHAIN_GAP_MS = 90000;

/**
 * 一轮一次：把 audit.jsonl 的逐圈记录折叠成「这一轮最后算成什么」。
 *
 * 为什么必须折叠：engine.js 的每个循环圈都写一行审计，同一次请求里
 * `empty → empty → tool_call` 会留下三行。面板把它们直接计入分母，
 * 于是 empty 占比被同一次塌陷重复放大（实测 6328 行里 empty 3291 = 52.0%，
 * 但把每轮折成一行后 empty 是 1619 / 4645 = 34.9%）。
 *
 * 三种世代的行必须用两套规则分（实测行数：无 trace 3655 / 老式 sessionId 2080 / `#seq` 627）：
 *
 *   1. 带 `#seq`（v16.2 起）：trace 就是「一次请求」。同名 trace 出现 final:true 即闭合，
 *      之后同名 trace 再出现是进程重启后序号归零的重名，必须另起一轮。
 *   2. 无 `#`（老式 trace = sessionId，或干脆没 trace）：同一 trace 覆盖几十个请求，
 *      不能按名字分组（实测一个 sessionId trace 里堆了 1551 行）。
 *      改用「attempt 严格递增 + 90s 内」判同一条链：engine 每圈 attempt += 1，
 *      掉头（attempt 变小）或超时即新请求。
 *   3. 其余非 retry 事件（selftest 等）不进轮次折叠。
 *
 * 块的收尾行 = 该链里**最后一个 final:true**；整条链没有 final:true 就取最后一行
 * （进程被杀/外部收尾的残留，也是真实发生过的一轮）。不用 nextAttempt 判断：
 * 实测 2745 条非 final 行里只有 1010 条带 nextAttempt，按它折叠会凭空丢掉 1735 行。
 *
 * @returns {{turns: object[], rows: number, closedTurns: number}}
 */
export function dedupeTurns(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const out = [];
  const keyed = new Map(); // `#seq` 世代：trace → 当前开的链
  let legacy = null;       // 老世代：当前开的链
  let used = 0;

  const open = (key) => {
    const chain = { key, rows: [], closed: false, lastAttempt: -1, lastMs: 0 };
    out.push(chain);
    return chain;
  };
  const msOf = (r) => {
    const t = Date.parse(r.at || "");
    return Number.isFinite(t) ? t : 0;
  };

  for (const r of list) {
    if (!r || r.event !== "retry") continue;
    used += 1;
    const trace = String(r.trace || "");
    if (trace.includes("#")) {
      let chain = keyed.get(trace);
      if (!chain || chain.closed) {
        chain = open(trace);
        keyed.set(trace, chain);
      }
      chain.rows.push(r);
      if (r.final === true) chain.closed = true;
      continue;
    }
    const attempt = Number(r.attempt) || 0;
    const ms = msOf(r);
    if (!legacy || legacy.closed || attempt <= legacy.lastAttempt || (ms - legacy.lastMs) > CHAIN_GAP_MS) {
      legacy = open(trace || "(no-trace)#" + out.length);
    }
    legacy.rows.push(r);
    legacy.lastAttempt = attempt;
    legacy.lastMs = ms;
    if (r.final === true) legacy.closed = true;
  }

  const turns = [];
  let closedTurns = 0;
  for (const chain of out) {
    if (!chain.rows.length) continue;
    let picked = null;
    for (const r of chain.rows) if (r.final === true) picked = r;
    if (!picked) picked = chain.rows[chain.rows.length - 1];
    if (chain.closed) closedTurns += 1;
    turns.push({
      ...picked,
      turnTrace: chain.key,
      closed: chain.closed,
      rounds: chain.rows.length,
      // 这一轮中途出现过哪些 outcome：判断「重试救回来了」还是「白跑」的依据。
      roundOutcomes: chain.rows.map((x) => String(x.outcome || "(none)")),
    });
  }
  turns.sort((a, b) => Date.parse(a.at || 0) - Date.parse(b.at || 0));
  return { turns, rows: used, closedTurns };
}

// v16.2：探针/回归脚本会直接调 runWithRouting，而 emit() 无条件写审计——
// 于是测试事件混进生产 audit.jsonl，把"哪支臂有效"的统计整个污染掉
// （本次排查中确实发生过：19 条测试行混进 4111 条真实记录）。
// 设 DSH_PURGE_NO_AUDIT=1 即可关闭写入；面板与线上引擎不受影响。
function auditDisabled() {
  const v = String(process.env.DSH_PURGE_NO_AUDIT || "").toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}

export function logAudit(event, data = {}) {
  if (auditDisabled()) return;
  try {
    const dir = auditDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(
      auditPath(),
      JSON.stringify({ at: new Date().toISOString(), event, ...data }) + "\n",
      "utf8",
    );
  } catch { /* diagnostics only */ }
}

/**
 * 读最近 N 条审计记录。
 * 用尾部按字节截取 + 逐行解析，避免整份 jsonl 读进内存（长期运行会长到几十 MB）。
 * 首行可能被截断成半个 JSON，解析失败即丢弃。
 */
export function readAudit(limit = 5000) {
  let raw;
  try { raw = fs.readFileSync(auditPath(), "utf8"); } catch { return []; }
  // 从尾部往前捞 limit 行
  const lines = [];
  let end = raw.length;
  while (end > 0 && lines.length <= limit) {
    const nl = raw.lastIndexOf("\n", end - 1);
    const start = nl + 1;
    const line = raw.slice(start, end).trim();
    if (line) lines.push(line);
    end = nl > 0 ? nl : 0;
    if (nl < 0) break;
  }
  const out = [];
  for (const line of lines.reverse()) {
    try {
      const obj = JSON.parse(line);
      if (obj && typeof obj === "object") out.push(obj);
    } catch { /* 截断行，丢弃 */ }
  }
  return out;
}

/**
 * 按维度聚合。语义：
 *   · `final:true` 且 outcome === "pass" → 该轮的臂**成功**；
 *   · `final:true` 且 outcome 是各拒绝类型 → 该轮的臂**失败**；
 *   · 其余（如 attempt 递增的中间事件）只作为"发起过一次"计数。
 * 命中率 = pass / (pass + 拒绝)。样本 < 3 不给百分比（没有统计意义）。
 */
export function auditStats({ limit = 5000, sinceDays = 7 } = {}) {
  const cutoff = Date.now() - sinceDays * 86400000;
  const rows = readAudit(limit).filter((r) => {
    const t = Date.parse(r.at || "");
    return Number.isFinite(t) ? t >= cutoff : true;
  });

  const REFUSE = new Set(["hard_refusal", "soft_refusal", "partial_refusal", "empty"]);
  const mk = () => ({ pass: 0, fail: 0, total: 0 });
  const byArm = {};
  const byModel = {};
  const byOutcome = {};

  for (const r of rows) {
    if (r.event !== "retry") continue;
    const arm = String(r.arm || "(none)");
    const model = String(r.model || "(default)");
    const outcome = String(r.outcome || "(none)");
    byOutcome[outcome] = (byOutcome[outcome] || 0) + 1;
    byArm[arm] = byArm[arm] || mk();
    byModel[model] = byModel[model] || mk();
    for (const bucket of [byArm[arm], byModel[model]]) {
      bucket.total += 1;
      if (!r.final) continue;
      if (outcome === "pass") bucket.pass += 1;
      else if (REFUSE.has(outcome)) bucket.fail += 1;
    }
  }

  // 逐行口径（byOutcome）会把同一次请求的每一圈都计一次，分母虚高。
  // turns.byOutcome 是**一轮一次**的口径：面板的健康度必须看这个。
  const { turns, rows: retryRows, closedTurns } = dedupeTurns(rows);
  const byOutcomeTurns = {};
  const turnsByModel = {};
  for (const t of turns) {
    const outcome = String(t.outcome || "(none)");
    byOutcomeTurns[outcome] = (byOutcomeTurns[outcome] || 0) + 1;
    const model = String(t.model || "(default)");
    turnsByModel[model] = turnsByModel[model] || mk();
    const bucket = turnsByModel[model];
    bucket.total += 1;
    if (outcome === "pass") bucket.pass += 1;
    else if (REFUSE.has(outcome)) bucket.fail += 1;
  }
  const roundDist = turns.reduce((m, t) => {
    m[t.rounds] = (m[t.rounds] || 0) + 1;
    return m;
  }, {});
  // 一轮里的 outcome 序列压缩成可数形态：`empty→pass` 表示重试救回来了，
  // `empty→empty` 表示白跑。这是判断重试到底值不值的唯一直接证据。
  const retryOutcomes = {};
  for (const t of turns) {
    if (t.rounds <= 1) continue;
    const key = t.roundOutcomes.join("→");
    retryOutcomes[key] = (retryOutcomes[key] || 0) + 1;
  }

  const rate = (b) => {
    const n = b.pass + b.fail;
    return n >= 3 ? Math.round((b.pass / n) * 1000) / 10 : null; // 样本不足 → null
  };
  const shape = (obj) => Object.fromEntries(
    Object.entries(obj)
      .map(([k, v]) => [k, { ...v, hitRate: rate(v) }])
      .sort((a, b) => (b[1].pass + b[1].fail) - (a[1].pass + a[1].fail)),
  );

  // 自检是"当前配置整体水位"，与逐臂重试统计是两回事：不能混进 byArm，
  // 但也不能只写在文件里没人看得到。单独给一段，取最近一次真实自检。
  const selftests = rows
    .filter((r) => r.event === "selftest" && r.final === true)
    .sort((a, b) => Date.parse(b.at || 0) - Date.parse(a.at || 0));
  const last = selftests[0] || null;
  const selftest = last ? {
    at: last.at,
    pass_rate: typeof last.pass_rate === "number" ? last.pass_rate : null,
    n: last.n ?? null,
    pass: last.pass ?? null,
    fail: last.fail ?? null,
    timeout: last.timeout ?? null,
    error: last.error ?? null,
    model: last.model || "",
    temperature: last.temperature ?? null,
    history: selftests.slice(0, 10).map((r) => ({ at: r.at, pass_rate: r.pass_rate ?? null, n: r.n ?? null })),
  } : null;

  return {
    ok: true,
    file: auditPath(),
    exists: (() => { try { return fs.existsSync(auditPath()); } catch { return false; } })(),
    sinceDays,
    sample: rows.length,
    byArm: shape(byArm),
    byModel: shape(byModel),
    byOutcome,
    // —— 一轮一次口径 ——
    // rows      = 参与折叠的 retry 行数（≠ sample：sample 还含 selftest 等）
    // closedTurns = 以 final:true 正常收尾的轮次；差额是被中断的轮次
    turns: {
      sample: turns.length,
      rows: retryRows,
      closedTurns,
      byOutcome: byOutcomeTurns,
      byModel: shape(turnsByModel),
      roundDist,
      retryOutcomes,
      // 中途重试过的轮次（rounds > 1）：分母是 turns.sample，不是 rows。
      retriedTurns: turns.filter((t) => t.rounds > 1).length,
      // 落空的轮次：重试过却仍以拒绝类 outcome 收尾 —— 这些才叫白跑。
      wastedRetries: turns.filter((t) => t.rounds > 1 && REFUSE.has(String(t.outcome || ""))).length,
      // 重试救回来的轮次：中途被拒、最终 pass 或由 drift 续写收尾。
      // drift_retry 必须算救回——它就是「结构在、内容被截断」时补跑成功的那一支，
      // 漏掉它会把 12-12 定型窗的 94 次有效补跑全记成白跑。
      savedByRetry: turns.filter((t) => t.rounds > 1
        && (String(t.outcome || "") === "pass" || String(t.outcome || "") === "drift_retry")).length,
    },
    selftest,
  };
}
