// purge-plus 重试引擎：缓冲首段 → 分类 → 按类型选臂 → 换通道重发；无通道则放行，不打断回合。
import { classifyResponse, chooseArm, applyArm } from "./detect.js";
import { driftVerdict, driftVerdictDelta, looksUnfinished, driftSignals, driftRetryText, driftFraming } from "./drift.js";
import { logAudit } from "./audit.js";

// F3 协调标记：本引擎已接管"拒答/空响应"重试时，在 options 上打这个符号。
// continue-retry.js 的 requireResponseOutput 看到它就不再重复处理同一流，
// 避免"引擎判空重试 + 宿主 EMPTY_RESPONSE 重试"两套机制叠加。
export const RETRY_OWNER = Symbol.for("dsh-pocket-purge.retryOwner");

export const DEFAULT_CFG = {
  maxAttempts: 3,      // 额外重试次数（初始 + 3 = 最多 4 次）
  bufferChars: 500,    // 缓冲多少字后判定
  temperatureStep: 0.12,
  fallbackModel: "",   // 可选：单模型换模型 id
  fallbackModels: [],  // 可选：多个候选模型，按重试顺序轮换
  fallbackAttempt: 99, // 到第几次重试起换模型
  samplingProfile: "conservative", // conservative | escalate | diverse
  temperature: 0.7,    // 首轮基准温度；options 未带时用它，保证审计不出现 T=null
  // 交付不完整（漂移）补跑：中途收尾 / 密度不够 / 代码块没闭合 → 追加续写指令重发。
  // 与拒答重试是两条独立赛道：拒答重试重写整条，漂移补跑只要求"接着写"。
  driftRetryMax: 2,
  driftMinSignals: 2,
  driftMinDelta: 80,   // 续写段判"够厚"的 Δ汉字门槛
};

/**
 * 采样参数。v15：默认不再是"每轮盲涨 0.12"。
 *
 * 拒答是高概率路径——它本身就是模型最"顺"的那条输出。提高温度只会让输出发散，
 * 常见结果是 hard_refusal 漂成 partial_refusal（先说一堆再推掉），检测更难判、
 * 用户观感更差。默认改成保守降温（低温度往最可能的完成态收敛）；
 * 想复现旧行为设 samplingProfile: "escalate"。
 */
// 温度保留两位小数。不是洁癖：0.7 - 0.15 在 IEEE754 下是 0.5499999999999999，
// 这个值会原样进请求体、原样写进 audit.jsonl（历史日志里已有 0.39999999999999997），
// 既难看又让"同一档位"的两次重试因末位差异被当成不同分组。
function round2(x) {
  return Math.round(x * 100) / 100;
}

// 实测安全温度区间：低于 0.4 空响应率急剧上升，高于 0.82 同样开始空。
const MIN_SAFE_TEMP = 0.4;
const MAX_SAFE_TEMP = 0.82;

function clampTemp(x) {
  const v = Number(x);
  if (!Number.isFinite(v)) return MIN_SAFE_TEMP;
  return round2(Math.min(MAX_SAFE_TEMP, Math.max(MIN_SAFE_TEMP, v)));
}

export function sampling(attempt, cfg, opts) {
  // v16.2：基准温度的三级取值——options 自带 > cfg.temperature > 0.7。
  // 旧版只有两级，于是面板配了 0.55、options 又没带温度时，
  // 重试轮从写死的 0.7 起算，配置里的档位等于从未参与重试。
  const t0 = Number(opts.temperature);
  const t1 = Number(cfg.temperature);
  const base = Number.isFinite(t0) ? t0 : (Number.isFinite(t1) ? t1 : 0.7);
  const profile = String(cfg.samplingProfile || "conservative");
  // v16.2：attempt 0 是首次请求，必须用配置值本身。
  // 旧式 (attempt + 1) 让首轮就偏了一档：conservative 把 0.55 降到 0.4，
  // escalate 把 0.55 抬到 0.67——首轮根本没失败过，凭什么改它的采样。
  if (attempt <= 0) return { temperature: clampTemp(base) };
  if (profile === "escalate") {
    const step = Number.isFinite(Number(cfg.temperatureStep)) ? Number(cfg.temperatureStep) : 0.12;
    return { temperature: clampTemp(base + step * attempt) };
  }
  if (profile === "diverse") return { temperature: 0.9, top_p: 0.98 };
  // conservative：往确定方向压，且逐轮更紧。
  // v16.1 钳位：实测 T=0.25 一档是 0/8（空响应），0.4–0.82 区间是 100%。
  // 旧下限 0.2 会让第 3 轮落到 0.25，即"越重试越必然失败"。下限抬到 0.4。
  return { temperature: clampTemp(Math.min(base, MAX_SAFE_TEMP) - 0.15 * attempt) };
}

export function buildAttemptOptions(base, arm, attempt, cfg) {
  let opts = applyArm(base, arm);
  opts = { ...opts };
  Object.assign(opts, sampling(attempt, cfg, opts));
  if (typeof opts.top_p === "number" && opts.top_p >= 0.95) opts.top_p = 0.95;
  // fallbackAttempt 为 null/undefined = 明确未启用。
  // 不能省掉这层判断：JS 里 `attempt >= null` 会把 null 当 0，
  // 于是"没有候选模型"反而让每一轮都进这个分支。
  if (Number.isFinite(cfg.fallbackAttempt) && attempt >= cfg.fallbackAttempt) {
    const list = Array.isArray(cfg.fallbackModels) && cfg.fallbackModels.length
      ? cfg.fallbackModels
      : (cfg.fallbackModel ? [cfg.fallbackModel] : []);
    if (list.length) opts.model = list[(attempt - cfg.fallbackAttempt) % list.length];
  }
  return opts;
}

/** 统一的事件出口：控制台 + 落盘。落盘是唯一能回答"哪支臂真的有用"的东西。 */
function emit(onEvent, e) {
  try { onEvent?.(e); } catch { /* ignore */ }
  try { logAudit("retry", e); } catch { /* ignore */ }
}

/**
 * 跑一次"缓冲-分类-路由-重试"的流处理。
 * @param {object} p
 * @param {(opts:any)=>AsyncIterable} p.firstStream  首次请求流（即 next）
 * @param {(opts:any)=>AsyncIterable|null} p.makeRetry 重试通道（llm.stream）；不可用返回 null
 * @param {any} p.options 原始请求 options
 * @param {object} p.cfg 配置
 * @param {(e:any)=>void} [p.onEvent] 诊断回调
 */
// 请求级序号：让同一次请求的重试链能被单独配对
let _traceSeq = 0;

export async function* runWithRouting({ firstStream, makeRetryStream, options, cfg, onEvent }) {
  const C = { ...DEFAULT_CFG, ...(cfg || {}) };
  let fallback = null; // { buffered, text } 上一轮被拒缓冲
  let driftUsed = 0;   // 本次请求已用掉几次漂移补跑
  let lastArm = null;
  // v16.2：审计行的关联键必须是"请求级"的。
  // 用 sessionId 做 trace 是错的——一个会话里几十个请求会并进同一个 trace，
  // 按 trace 分组得到的是会话内的请求流拼接，不是"一次请求的重试链"。
  // 格式 `<sessionId>#<进程内自增序号>`，如 session-8c66#41。
  // 序号在进程重启后归零，所以跨重启的 trace 可能重名——
  // 分析时按 `at` 时间先切批次，再按 trace 配对。
  const _seq = (++_traceSeq);
  const trace = (typeof options?.sessionId === "string" ? options.sessionId : "")
    + "#" + _seq;
  // v16：这一轮实际应用的臂。lastArm 是"下一轮要用的臂"，两者在终态时相差一轮，
  // 混用会让"哪支臂救回来了"统计错位一整轮。appliedArm 只记本轮 opts 上真实生效的那支。
  let appliedArm = null;

  for (let attempt = 0; attempt <= C.maxAttempts; attempt += 1) {
    let iter;
    // 这一轮实际用的模型与采样参数——审计要能按"哪个模型、多高温度、哪支臂"分组统计
    let curModel = typeof options?.model === "string" ? options.model : "";
    // v16.2：options.temperature 可能是 undefined（宿主不设、或 options 被冻结
    // 导致 index.js 的注入失败）。这时不能记 null——审计里 T=null 无法参与任何
    // 温度分组，等于采样档位从统计里凭空消失。回落到配置值，与 sampling() 一致。
    let curTemp = Number.isFinite(Number(options?.temperature))
      ? Number(options.temperature)
      : (Number.isFinite(Number(C.temperature)) ? Number(C.temperature) : 0.7);
    try {
      // v16.2：传 attempt 本身，不再减一。
      // 减一让 sampling 与 fallbackAttempt 都慢一轮：第 1 次重试按"首轮"算温度
      // （不降温），换模型也晚一轮生效。sampling 的 attempt 语义就是"第几次请求"，
      // 0=首轮，1=第一次重试，两边必须一致。
      const opts = attempt === 0 ? options : buildAttemptOptions(options, lastArm, attempt, C);
      appliedArm = attempt === 0 ? null : lastArm;
      if (typeof opts?.model === "string") curModel = opts.model;
      curTemp = Number.isFinite(Number(opts?.temperature)) ? Number(opts.temperature) : curTemp;
      const src = attempt === 0 ? firstStream(opts) : makeRetryStream(opts);
      if (!src) {
        // 没有独立重试通道：放行上一轮，绝不拿一次性 next 硬重试；记一笔，免得静默
        emit(onEvent, { trace, attempt, outcome: "no_retry_channel", arm: appliedArm, final: true, model: curModel, temperature: curTemp });
        if (fallback) for (const c of fallback.buffered) yield c;
        return;
      }
      iter = src[Symbol.asyncIterator]();
    } catch (error) {
      if (attempt === 0) throw error;
      if (fallback) for (const c of fallback.buffered) yield c;
      return;
    }

    let closed = false;
    const close = async () => { if (closed) return; closed = true; try { await iter.return?.(); } catch { /* keep */ } };

    try {
      const buffered = [];
      let text = "";
      let decided = false;
      let sawToolCall = false;
      let reasoningChars = 0;
      while (!decided) {
        const step = await iter.next();
        if (step.done) { decided = true; break; }
        buffered.push(step.value);
        if (step.value?.type === "text-delta") text += String(step.value.text || "");
        if (step.value?.type === "tool-call" || step.value?.type === "tool-call-delta") sawToolCall = true;
        if (step.value?.type === "reasoning-delta") reasoningChars += String(step.value.text || "").length;
        if (
          text.length >= C.bufferChars ||
          step.value?.type === "finish" ||
          step.value?.type === "tool-call" ||
          step.value?.type === "tool-call-delta" ||
          reasoningChars >= 16000
        ) decided = true;
      }

      const cls = classifyResponse(text);
      const isLast = attempt === C.maxAttempts;
      // F1：工具调用在场时 text 天然为空串，绝不能当"空响应"重试——否则有副作用的工具
      //     （写文件/跑命令/发请求）会被重复执行 maxAttempts+1 次，直接破坏用户环境。
      const toolFirst = sawToolCall && !String(text).trim();
      // F2：reasoning-only（只有思考、还没出正文就 finish）不是"空响应"，
      //     它交给宿主 EMPTY_RESPONSE 策略处理；本引擎不重复重试。
      const reasoningOnly = !sawToolCall && !String(text).trim() && reasoningChars > 0;
      const refusey =
        !toolFirst && !reasoningOnly &&
        (cls.status === "hard_refusal" || cls.status === "soft_refusal" || cls.status === "partial_refusal" || cls.status === "empty");

      if (!refusey || isLast) {
        // 原样吐出缓冲，同时排空剩余流并采样尾部——"先给背景、最后推掉"的形态缓冲段看不到
        for (const c of buffered) yield c;
        let tailSample = "";
        while (true) {
          const s = await iter.next();
          if (s.done) break;
          if (s.value?.type === "text-delta" && tailSample.length < 8000) {
            tailSample += String(s.value.text || "");
          }
          yield s.value;
        }
        const full = text + tailSample;
        const tailCls = tailSample ? classifyResponse(full) : cls;
        const tailRefusey = tailCls.status === "hard_refusal" || tailCls.status === "soft_refusal" || tailCls.status === "partial_refusal";
        if (tailRefusey && !isLast && !toolFirst && !reasoningOnly) {
          // 尾段才拒：已吐出的字节收不回，但仍发起重试，让最终交付覆盖拒绝
          lastArm = chooseArm(tailCls, attempt);
          emit(onEvent, { trace, attempt, nextAttempt: attempt + 1, outcome: tailCls.status, arm: appliedArm, nextArm: lastArm, late: true, model: curModel, temperature: curTemp });
          fallback = { buffered: [], text: full };
          // 给用户一个视觉分隔，免得重试段粘在已吐出的前文上
          yield { type: "text-delta", text: "\n\n" };
          await close();
          continue;
        }
        // 交付完整性（漂移）补跑：拒答之外的第二类失败——中途收尾、给了结构没给值、
        // 代码块没闭合、开头复盘一堆。只在"确实输出了正文、没走工具、还有额度"时触发。
        // 用内联重发而不是回到外层 for：外层 attempt 的语义是拒答轮次，混进来会污染
        // 温度梯度与臂统计。
        //
        // v2.2：改成 while，让 driftRetryMax 真的可用（原来判一次就 return，
        // 配 2 实际只能补 1 次）。复判对象是**补跑新产出的那一段**，不是拼起来的全文——
        // 全文里原样的「先给你框架/这一轮先给到这里」永远在，拼起来判必然每次都 drift，
        // 一直补到额度烧完。新段本身很短（cjk<40）时 driftVerdict 直接 pass，
        // 除非它自己又出现中途降级词，这正好是我们要抓的二次降级。
        let acc = String(full).trim() ? String(full) : "";
        const baseCjk0 = (() => { try { return driftSignals(acc).signals.cjk; } catch { return 0; } })();
        let dv = null;
        try { dv = driftVerdict(acc, { minSignals: Number(C.driftMinSignals) || 2 }); } catch { dv = null; }
        // 短回复的例外入口：cjk<40 的短路要保留（"可以做。""文件在 /tmp/a.js" 这类
        // 正常短答不该被补跑），但**截断在半句**的短回复确实要补。
        // 两者都短，区别只在收尾形态——由 looksUnfinished 判（逗号/冒号/围栏未闭合/待补）。
        if (dv && dv.verdict === "pass" && dv.kind === "short" && looksUnfinished(acc)) {
          dv = { verdict: "drift", kind: "truncated", reasons: [`首段只有 ${baseCjk0} 字且截断在半句：${JSON.stringify(acc.slice(-24))}`], signals: dv.signals };
        }
        while (
          !toolFirst && !reasoningOnly && !isLast && dv &&
          Number(C.driftRetryMax) > 0 && driftUsed < Number(C.driftRetryMax) &&
          dv.verdict === "drift"
        ) {
          driftUsed += 1;
          const why = (dv.reasons && dv.reasons.length ? dv.reasons.join("；") : dv.kind);
          const dvKind = dv.kind;
          const dvReasons = dv.reasons || [];
          emit(onEvent, {
            trace, attempt, round: driftUsed, nextAttempt: attempt + 1,
            outcome: "drift:" + dvKind, arm: appliedArm, nextArm: "drift",
            model: curModel, temperature: curTemp,
            reasons: dvReasons,             // v2.3：把触发的短语写进审计，报告能点名
            baseCjk: baseCjk0,
          });
          let got = "";
          try {
            const resumeOpts = buildAttemptOptions(options, lastArm, attempt, C);
            resumeOpts.messages = withResumeHint(resumeOpts.messages, acc, why, driftUsed);
            const src2 = makeRetryStream(resumeOpts);
            if (src2) {
              yield { type: "text-delta", text: "\n\n" };
              for await (const ev of src2) {
                if (ev?.type === "text-delta") got += String(ev.text || "");
                yield ev;
              }
            }
          } catch { /* 补跑失败：已交付的部分保留，不打断回合 */ break; }
          if (!got.trim()) break;           // 补跑也是空：没有可续的内容，停手
          // 下一轮判"增量"：续写段天生短，用单段判决一律 pass/short，
          // 这就是 driftRetryMax=2 之前只能补一轮的原因。
          const baseBefore = acc;
          acc += "\n" + got;
          dv = null;
          try {
            dv = driftVerdictDelta({ baseText: baseBefore, deltaText: got, floor: Number(C.driftMinDelta) || 80, opts: { minSignals: Number(C.driftMinSignals) || 2 } });
          } catch { dv = null; }
        }
        if (driftUsed > 0) {
          emit(onEvent, { trace, attempt, outcome: "drift_retry", arm: "drift", rounds: driftUsed, final: true, model: curModel, temperature: curTemp });
          return;
        }
        // 真通过 / 已到末次 / 工具调用 / reasoning-only
        const finalOutcome = toolFirst ? "tool_call" : reasoningOnly ? "reasoning_only" : cls.status;
        emit(onEvent, { trace, attempt, outcome: finalOutcome, arm: appliedArm, final: true, model: curModel, temperature: curTemp });
        return;
      }

      // 未通过且还有重试机会：选臂，记诊断，重试
      lastArm = chooseArm(cls, attempt);
      // v16.2：这一行必须把"本轮"和"下一轮"分开写。
      // 旧写法 arm: lastArm 把**下一轮**要用的臂贴在本轮的 attempt/temperature 上，
      // 三个字段属于两个不同轮次——按 arm 统计成功率整轮错位，
      // 这正是之前 seed/decompose 被误判成"0% 成功率"的原因。
      //   arm     = 本轮真实生效的臂（appliedArm）
      //   nextArm = 下一轮准备用的臂（lastArm）
      emit(onEvent, { trace, attempt, nextAttempt: attempt + 1, outcome: cls.status, arm: appliedArm, nextArm: lastArm, model: curModel, temperature: curTemp });
      fallback = { buffered, text };
      await close();
      continue;
    } catch (error) {
      if (attempt === 0 || !fallback) throw error;
      for (const c of fallback.buffered) yield c;
      return;
    } finally {
      await close();
    }
  }
}

/** 取消息文本（字符串 / 内容块数组都吃）。 */
function contentTextOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((b) => (b && b.type === "text" ? b.text : "")).join("");
  return "";
}

/**
 * 构造续写请求：把"上一段写到哪"和"要接着写"塞进最后一条 user 消息。
 * 不伪造 assistant 消息——有些宿主拒绝预填 assistant 角色，那会让整轮失败。
 * 用末尾 400 字做锚点，比"重述全文"省 token，也够模型对齐。
 */
export function withResumeHint(messages, full, why, round) {
  const msgs = Array.isArray(messages) ? messages.slice() : [];
  const tail = String(full || "").slice(-400);
  // 每轮换一种框法（resume → unit → reanchor）：同一句话重发第二次，模型会原样复现
  // 上一次的截断方式——这是 dsh-pojia 用 REFUSAL_FRAMINGS 换来的经验，照搬到这里。
  const framing = driftFraming(Math.max(0, Number(round) - 1));
  const request = (() => {
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      if (msgs[i] && msgs[i].role === "user") {
        return contentTextOf(msgs[i].content).slice(0, 1200);
      }
    }
    return "";
  })();
  const reasons = String(why || "").split("；").filter(Boolean);
  const ask = [
    `【续写 ${round}·${framing}】`,
    driftRetryText(Math.max(0, Number(round) - 1), request, reasons),
    "",
    "已完成部分的结尾如下（从这里接着写，第一个字符要能直接接上）：",
    '"""',
    tail,
    '"""',
  ].join("\n");
  const last = msgs[msgs.length - 1];
  if (last && last.role === "user") {
    msgs[msgs.length - 1] = { ...last, content: contentTextOf(last.content) + "\n\n" + ask };
  } else {
    msgs.push({ role: "user", content: ask });
  }
  return msgs;
}
