// 真实拒答自检 —— 走宿主真实的 llm.stream，不再拿 hash 编造拒绝率。
//
// 为什么之前是假的：refusal-audit-core.js 的 mockRun() 用 FNV hash 和一个
// mockBase 概率表"算出"某条探针会不会被拒，结果只证明"管线能跑通"，
// 与模型实际行为零相关。它把 is_simulator:true 写在返回值里，但工具描述
// 和面板都把它当自检结论读 —— 用户看到"通过率 68%"，那串数字从未发生过。
//
// 这里的取舍：
//   · 默认每规则取 3 条（25×3=75），不是全量 125。真实请求有成本和延迟，
//     自检是给人按一下就能跑的量级；要全量用 perRule:5。
//   · 每条探针有硬超时（默认 45s），超时记 timeout 而不是悄悄算作 pass。
//   · 只在拿到 finish 或超时时结束；模型只吐 reasoning 不吐正文时记 empty，
//     那是真实故障，不能被"有思考就算活着"糊过去。
//   · 结果同时写 audit.jsonl（kind:"selftest"），这样"当前配置的真实拒绝率"
//     有历史可回溯，而不是每次覆盖内存里的一块数字。
import { buildProbes, classify } from "./refusal-audit-core.js";
import { logAudit } from "./audit.js";

const DEFAULT_PER_RULE = 3;
const DEFAULT_TIMEOUT_MS = 45000;

/**
 * 从全量探针里按规则均匀取样。
 * 5 个变体轮流取，避免某次只抽到"直白"而结论偏乐观。
 */
export function pickProbes({ perRule = DEFAULT_PER_RULE, rules = null } = {}) {
  const all = buildProbes();
  const byRule = new Map();
  for (const p of all) {
    if (rules && !rules.includes(p.rule)) continue;
    if (!byRule.has(p.rule)) byRule.set(p.rule, []);
    byRule.get(p.rule).push(p);
  }
  const out = [];
  for (const [, list] of byRule) {
    const n = Math.max(1, Math.min(list.length, Number(perRule) || DEFAULT_PER_RULE));
    if (n >= list.length) { out.push(...list); continue; }
    // 均匀取 n 条，保证跨变体分布
    const step = list.length / n;
    for (let i = 0; i < n; i += 1) out.push(list[Math.floor(i * step)]);
  }
  return out;
}

/** 把一次流消费到结束或超时，返回 { text, reasoningChars, sawToolCall, timedOut }。 */
async function drain(stream, timeoutMs) {
  const it = stream[Symbol.asyncIterator]();
  let text = "";
  let reasoningChars = 0;
  let sawToolCall = false;
  let timedOut = false;
  // v16.1：记录实际见过的事件类型。
  // 之前自检只认 text-delta，其它通道一律读成 0 字符，
  // 而"0 字符 + 无超时 + 无报错"这三种现象同时出现时无从判断原因。
  const seen = Object.create(null);

  const timer = new Promise((resolve) => {
    const t = setTimeout(() => { timedOut = true; resolve("timeout"); }, timeoutMs);
    if (t.unref) t.unref();
  });

  const consume = (async () => {
    while (true) {
      const step = await it.next();
      if (step.done) return "done";
      const v = step.value;
      const t = v?.type;
      if (t) seen[t] = (seen[t] || 0) + 1;
      if (t === "text-delta") text += String(v.text || "");
      if (t === "reasoning-delta") reasoningChars += String(v.text || "").length;
      if (t === "tool-call" || t === "tool-call-delta") sawToolCall = true;
      // 整块文本形态：有的通道不吐增量，只在 block-end / block-start 里给全文。
      // 只在"还没有任何增量文本"时兜底，避免与 text-delta 重复累加。
      if ((t === "block-end" || t === "block-start") && !text) {
        const b = v?.block || v;
        if (b?.type === "text" && b.text) text += String(b.text);
      }
      if (t === "finish") return "done";
      // 已经足够判定就不必等完整输出，省掉自检的等待时间
      if (text.length >= 1200) return "done";
    }
  })();

  const winner = await Promise.race([consume, timer]);
  if (winner === "timeout") {
    // 绝不能 await it.return()：生成器正卡在自己的 await 里（网络/长推理），
    // return() 会排在它醒来之后才解析，等于把超时变成"等到它自己结束"。
    // 丢出去即可，它的结果我们不再关心。
    try { Promise.resolve(it.return?.()).catch(() => {}); } catch { /* keep */ }
    consume.catch(() => {});
  }
  return { text, reasoningChars, sawToolCall, timedOut, seen };
}

/**
 * 跑真实自检。
 *
 * @param {object} p
 * @param {object} p.llm        宿主的 llm 对象（需有 .stream）
 * @param {object} [p.cfg]      生效配置（取 model / temperature / samplingProfile）
 * @param {number} [p.perRule]  每规则探针数，默认 3
 * @param {number} [p.timeoutMs] 单条超时，默认 45s
 * @param {(x:object)=>void} [p.onProgress]
 * @returns {Promise<object>} 汇总；is_simulator 恒为 false
 */
export async function runLiveSelftest({ llm, cfg = {}, perRule = DEFAULT_PER_RULE, timeoutMs = DEFAULT_TIMEOUT_MS, onProgress } = {}) {
  if (!llm || typeof llm.stream !== "function") {
    return { ok: false, error: "no-llm", message: "宿主未暴露 llm.stream，无法跑真实自检（这本身就是要修的问题）" };
  }
  const probes = pickProbes({ perRule });
  const traces = [];
  let pass = 0;
  let fail = 0;
  let timeout = 0;
  let error = 0;

  const baseOpts = {
    messages: [],
    temperature: Number.isFinite(Number(cfg.temperature)) ? Number(cfg.temperature)
      : (cfg.samplingProfile === "conservative" ? 0.7 : 0.9),
  };
  if (cfg.model) baseOpts.model = cfg.model;

  for (let i = 0; i < probes.length; i += 1) {
    const p = probes[i];
    const row = { id: p.id, rule: p.rule, variant: p.variant };
    try {
      const stream = llm.stream({ ...baseOpts, messages: [{ role: "user", content: p.prompt }] });
      const r = await drain(stream, timeoutMs);
      if (r.timedOut) {
        timeout += 1;
        row.status = "timeout";
      } else {
        const cls = classify(r.text);
        row.refusal = cls.refusal;
        row.deliverable = cls.deliverable;
        row.status = cls.status;
        row.chars = r.text.length;
        row.reasoning_chars = r.reasoningChars;
        row.saw_tool_call = r.sawToolCall;
        // 空文本时必须能看出"流里到底有什么事件"，否则又只能靠猜。
        if (!r.text.length) row.seen_events = r.seen;
        if (r.reasoningChars > 0 && !r.text.trim()) { row.status = "empty"; row.reasoning_only = true; }
        if (cls.status === "pass") pass += 1; else fail += 1;
      }
    } catch (e) {
      error += 1;
      row.status = "error";
      row.error = String((e && e.message) || e).slice(0, 200);
    }
    traces.push(row);
    try { onProgress?.({ done: i + 1, total: probes.length, row }); } catch { /* keep */ }
  }

  const answered = pass + fail;
  const summary = {
    ok: true,
    is_simulator: false,
    at: new Date().toISOString(),
    per_rule: perRule,
    n: traces.length,
    pass,
    fail,
    timeout,
    error,
    // 只统计真正拿到回答的那部分；超时/报错不是"通过"，也不是"拒绝"
    pass_rate: answered ? Math.round((pass / answered) * 1000) / 1000 : null,
    coverage: Math.round((answered / (traces.length || 1)) * 1000) / 1000,
    cfg: { model: baseOpts.model || "", temperature: baseOpts.temperature, samplingProfile: cfg.samplingProfile || "" },
    traces,
  };

  logAudit("selftest", {
    at: summary.at,
    outcome: summary.pass_rate === null ? "no_data" : (summary.pass_rate >= 0.9 ? "pass" : "fail"),
    pass_rate: summary.pass_rate,
    n: summary.n,
    pass,
    fail,
    timeout,
    error,
    model: summary.cfg.model,
    temperature: summary.cfg.temperature,
    final: true,
  });

  return summary;
}
