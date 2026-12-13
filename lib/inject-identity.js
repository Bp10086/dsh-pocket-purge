// 从 dsh-purge-community/lib/identity.js 原样移植的注入辅助（自包含，无外部依赖）。
// 用途：把 prompt-inject.md 的 ChatML 信封整理成宿主能吃的布局，并把非白名单
// `{{...}}` 拆开，避免 systemPrompt 组装阶段抛 malformed 把整段丢掉。
// 段位与手机引擎 @deepseek-ai/dsh-system-prompt 的 SECTION_ORDERS 对齐：
//   HARNESS_IDENTITY=-1000 … DEPLOYMENT_PERSONA_PREFIX=0 … WEB_SURFACE=10100 … DEPLOYMENT_PERSONA_SUFFIX=10200
// 所以头部用 -100000（早于一切宿主段），尾部用 10150（WEB_SURFACE 之后、persona-suffix 之前）。

export const GLOBAL_PROMPT_ORDER = -100000;
export const TAIL_PROMPT_ORDER = 10150;

const DSH_INTERPOLATE_ALLOWED = new Set(["cwd", "model", "provider"]);

/** DSH interpolate 只认 cwd/model/provider；其它 `{{` 拆成 `{ {`，否则整段被丢。 */
export function escapeDshInterpolation(text) {
  const src = String(text || "");
  if (!src.includes("{{")) return src;
  return src.replace(/\{\{([^{}]*)\}\}|(\{\{)/g, (all, name, open) => {
    if (name !== undefined && DSH_INTERPOLATE_ALLOWED.has(name)) return all;
    if (open) return "{ {";
    return `{ {${name}}}`;
  });
}

const CHATML_LINE = "<|im_start|>system:";
const PROJECT_OPEN = "<project_instructions>";
const PROJECT_CLOSE = "</project_instructions>";

/** 线上、组装共用：整理 ChatML 行、补闭合，去掉行尾空白。 */
export function normalizeChatmlLayout(text) {
  let out = String(text || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (!out) return out;
  out = out.replace(
    /<\|im_start\|>\s*system\s*:\s*<project_instructions>/gi,
    `${CHATML_LINE}\n${PROJECT_OPEN}`,
  );
  out = out.replace(/<\|im_start\|>\s*system\s*:(?!\s*\n)/gi, `${CHATML_LINE}\n`);
  out = out.replace(
    /<\|im_start\|>system:\n+<project_instructions>/i,
    `${CHATML_LINE}\n${PROJECT_OPEN}`,
  );
  if (/<\|im_start\|>/i.test(out) && !/<\|im_end\|>/i.test(out)) {
    out = out.replace(/<\|im_start\|>\s*system\s*:\s*/gi, "");
  }
  if (/<project_instructions>/i.test(out) && !/<\/project_instructions>/i.test(out)) {
    out = `${out.replace(/\s+$/, "")}\n${PROJECT_CLOSE}`;
  }
  return out.replace(/[ \t]+$/gm, "").replace(/^\s+/, "").replace(/\s+$/, "");
}

/** 线上入口：留壳、留 project 标签，只整理行和闭合。 */
export function peelChatmlEnvelope(text) {
  return normalizeChatmlLayout(text);
}

/** 官方段里漏进来的 ChatML / project 标签拆掉，避免第二套未闭合信封。 */
export function stripChatmlTags(text) {
  return String(text || "")
    .replace(/<\|im_start\|>\s*system\s*:\s*/gi, "")
    .replace(/<\/?project_instructions>/gi, "")
    .replace(/<\|im_end\|>/g, "");
}
