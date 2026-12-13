// 首轮请求预处理：去历史拒绝 + 元请求改写 + 题材注入 + 尾锚点 + 重试归属标记。
//
// 为什么单独成模块：cordis 的 `next` 是**无参**函数（lib/index.js:903-918，
// `const next = () => dispatch()`），把改好的副本 `next(o)` 传进去，副本会被丢弃，
// 下游与 adapterStream 仍然拿到原始 options。
//
// 两条硬约束，都在真机上撞过：
//  · 14.0.0：直接往 options 写 Symbol → "object is not extensible"
//    （dsh-llm prepareCall 对 config 做 deepFreeze，src/index.ts:991），整轮报废。
//  · 14.0.1：冻结时改去调 ctx.llm.stream() 重入 → 原请求链断掉，完全不工作。
//
// 14.0.2 结论：**能就地改就就地改；改不了就原样放行，绝不重入、绝不抛异常。**
// 首轮改写是"锦上添花"，请求本身能正常发出去才是底线。
import { looksLikeRefusal } from "./refusal-retry.js";
import { rewriteOptions } from "./rewrite.js";
import { appendTailAnchor } from "./tail-anchor.js";
import { appendRouteHints } from "./auto-route.js";
import { RETRY_OWNER } from "./engine.js";

export function contentText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((b) => (b && b.type === "text" ? b.text : "")).join("");
  return "";
}

/**
 * 就地删掉历史里模型自己的拒绝消息。
 * @returns {boolean} 是否真的改了（对象/数组不可写时返回 false，什么都不做）
 */
function stripPriorRefusalsInPlace(options) {
  const msgs = options && options.messages;
  if (!Array.isArray(msgs)) return false;
  if (Object.isFrozen(msgs)) return false;          // 冻结数组：不碰，交给重试轮
  let changed = false;
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    const m = msgs[i];
    if (m && m.role === "assistant" && looksLikeRefusal(contentText(m.content))) {
      msgs.splice(i, 1);
      changed = true;
    }
  }
  return changed;
}

/**
 * 首轮预处理。**只会就地修改**，绝不返回新对象、绝不抛异常。
 * @param {any} options llm/stream 的 options
 * @param {any} config  插件配置（reframe / stripMode / tailAnchor / autoRoute）
 * @returns {{rewrote:boolean, stripped:boolean, anchored:boolean, routed:string[], skipped:string}}
 */
export function prepareFirstRoundOptions(options, config = {}) {
  const out = { rewrote: false, stripped: false, anchored: false, routed: [], skipped: "" };
  if (!options || typeof options !== "object") { out.skipped = "no options"; return out; }
  if (!Object.isExtensible(options)) { out.skipped = "options not extensible"; return out; }

  try {
    out.stripped = stripPriorRefusalsInPlace(options);
  } catch (error) {
    out.skipped = "strip: " + String(error && error.message || error);
  }

  // 元请求改写：只在能就地改时做。rewriteOptions 冻结时返回新对象，这里不接受，
  // 因为新对象传不到下游（next 无参），留着也无效，反而会让调用方误判。
  if (config.reframe !== false) {
    try {
      const before = JSON.stringify(options.messages && options.messages.at(-1) || null);
      const ret = rewriteOptions(options, config);
      const after = JSON.stringify(options.messages && options.messages.at(-1) || null);
      out.rewrote = ret === options && before !== after;
      if (ret !== options) out.skipped = out.skipped || "rewrite wants a copy";
    } catch (error) {
      out.skipped = out.skipped || ("rewrite: " + String(error && error.message || error));
    }
  }

  // 题材自动注入：命中触发词就把对应补丁片拼到最后一条 user 消息末尾。
  // 与尾锚点同一位置（离生成最近），但内容按需——常驻正文不必背着 25k 字。
  // 放在锚点之前：先给素材，再给执行约束，约束离生成最近。
  if (config.autoRoute !== false) {
    try {
      const r = appendRouteHints(options, { max: config.autoRouteMax, capChars: config.autoRouteChars });
      if (r.applied) out.routed = r.ids;
      else if (r.reason && r.reason !== "no route hit" && r.reason !== "already routed") {
        out.skipped = out.skipped || ("route: " + r.reason);
      }
    } catch (error) {
      out.skipped = out.skipped || ("route: " + String(error && error.message || error));
    }
  }

  // 尾锚点：挂在**最后一条 user 消息末尾**（不是 system）。
  // system prompt 在长会话里权重衰减，注入正文已经在那里；用户消息末尾才是离生成最近
  // 的位置。同样只接受就地改动——换新对象传不到下游（next 无参），留着反而误判。
  if (config.tailAnchor !== false) {
    try {
      const res = appendTailAnchor(options);
      if (res.applied && res.options === options) out.anchored = true;
      else if (res.options !== options) out.skipped = out.skipped || "anchor wants a copy";
    } catch (error) {
      out.skipped = out.skipped || ("anchor: " + String(error && error.message || error));
    }
  }

  // F3 标记：只在能加属性时加，加不上就算了——它只是让 continue-retry 别重复处理，
  // 拿不到最坏是多一次空响应重试，不允许它影响请求本身。
  try {
    if (Object.isExtensible(options)) options[RETRY_OWNER] = "engine";
  } catch { /* 忽略 */ }

  return out;
}
