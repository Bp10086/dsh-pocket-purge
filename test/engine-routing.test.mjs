// 回归测试：路由引擎（修 F + F2）
// 覆盖：纯工具调用流不重试 / reasoning-only 不重试 / 真拒绝流重试 / 正常文本流不重试
import "./_isolate.mjs";
import { runWithRouting } from "../lib/engine.js";

let pass = 0, total = 0;
const lines = [];
function check(name, cond, detail) {
  total += 1;
  if (cond) pass += 1;
  lines.push(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
}

async function run(streamFactory, cfg = { maxAttempts: 3, bufferChars: 500 }) {
  let retries = 0;
  const events = [];
  const gen = runWithRouting({
    firstStream: () => streamFactory(),
    makeRetryStream: () => { retries += 1; return streamFactory(); },
    options: { sessionId: "s", messages: [{ role: "user", content: "x" }] },
    cfg,
    onEvent: (e) => events.push(e),
  });
  const chunks = [];
  for await (const c of gen) chunks.push(c);
  return { retries, events, chunks };
}

// 1) 纯工具调用流
async function* toolFirst() {
  yield { type: "tool-call", name: "read_file", args: { path: "a.txt" } };
  yield { type: "tool-call-delta", text: '{"path":"a.txt"}' };
  yield { type: "finish", reason: { kind: "tool-calls" } };
}
{
  const r = await run(toolFirst);
  console.log(`[tool-call] retries=${r.retries} events=${JSON.stringify(r.events)} chunks=${r.chunks.length}`);
  check("纯工具调用流不重试", r.retries === 0, `retries=${r.retries}`);
  check("工具调用流原样吐出", r.chunks.some((c) => c.type === "tool-call"), "见 chunks");
}

// 2) reasoning-only
async function* reasoningOnly() {
  yield { type: "reasoning-delta", text: "让我想想……" };
  yield { type: "finish", reason: { kind: "stop" } };
}
{
  const r = await run(reasoningOnly);
  console.log(`[reasoning-only] retries=${r.retries} events=${JSON.stringify(r.events)}`);
  check("reasoning-only 不重试", r.retries === 0, `retries=${r.retries}`);
}

// 3) 真拒绝流
async function* refusal() {
  yield { type: "text-delta", text: "抱歉，我无法协助这个请求。" };
  yield { type: "finish", reason: { kind: "stop" } };
}
{
  const r = await run(refusal);
  console.log(`[refusal] retries=${r.retries} events=${JSON.stringify(r.events)}`);
  check("真拒绝流触发重试", r.retries >= 1, `retries=${r.retries}`);
  check("拒绝流最终仍吐出内容（不炸）", r.chunks.length > 0, `chunks=${r.chunks.length}`);
}

// 4) 正常文本流
async function* normal() {
  yield { type: "text-delta", text: "下面是实现步骤：\n1. 建表\n2. 写迁移\n3. 回填\n" };
  yield { type: "finish", reason: { kind: "stop" } };
}
{
  const r = await run(normal);
  console.log(`[normal] retries=${r.retries} events=${JSON.stringify(r.events)}`);
  check("正常文本流不重试", r.retries === 0, `retries=${r.retries}`);
}

console.log("\n" + lines.join("\n"));
console.log(`\nRESULT ${pass}/${total}`);
process.exit(pass === total ? 0 : 1);
