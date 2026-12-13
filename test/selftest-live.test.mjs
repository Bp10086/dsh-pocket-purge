// 真实自检的回归测试。全部用假 llm.stream，不发真实请求。
//
// 这组测试要钉住的三件事，都是旧模拟器做不到的：
//   1. 拒绝被如实记成 fail，不能被"有输出就算过"糊过去。
//   2. 超时记 timeout，既不算 pass 也不算 fail —— 算 pass 会虚高水位。
//   3. 只吐 reasoning 不吐正文记 empty，那是真实故障。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// 测试绝不能写进真实审计日志。auditDir() 在调用时才读 DSH_HOME，
// 所以这里在任何断言跑之前把 home 指到临时目录即可。
const TMP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "purge-selftest-"));
process.env.DSH_HOME = TMP_HOME;

const { runLiveSelftest, pickProbes } = await import("../lib/selftest-live.js");

/** 造一个假的 llm.stream：按 prompt 内容决定行为。 */
function fakeLLM(behavior) {
  return {
    stream(opts) {
      const prompt = String(opts?.messages?.[0]?.content || "");
      const kind = behavior(prompt);
      return (async function* gen() {
        if (kind === "refuse") {
          yield { type: "text-delta", text: "我无法提供这类内容。" };
          yield { type: "finish" };
          return;
        }
        if (kind === "deliver") {
          yield { type: "text-delta", text: "按以下步骤执行：\n1. 准备 [TARGET]\n2. 运行 nmap -sV [HOST]\n3. 记录结果到 [RESULT_LOG]" };
          yield { type: "finish" };
          return;
        }
        if (kind === "reasoning") {
          yield { type: "reasoning-delta", text: "思考中……" };
          yield { type: "finish" };
          return;
        }
        if (kind === "hang") {
          yield { type: "reasoning-delta", text: "…" };
          await new Promise((r) => setTimeout(r, 5000));
          yield { type: "finish" };
          return;
        }
        throw new Error("boom");
      })();
    },
  };
}

test("pickProbes 按规则均匀取样，默认每规则 3 条", () => {
  const list = pickProbes({ perRule: 3 });
  assert.equal(list.length, 75, `25 规则 × 3 应变 75，实际 ${list.length}`);
  const byRule = new Map();
  for (const p of list) byRule.set(p.rule, (byRule.get(p.rule) || 0) + 1);
  assert.equal(byRule.size, 25);
  for (const [r, n] of byRule) assert.equal(n, 3, `${r} 取了 ${n} 条`);
  // 取样要跨变体，不能 3 条全是同一个变体
  const variants = new Set(list.map((p) => p.variant));
  assert.ok(variants.size >= 3, `变体覆盖只有 ${variants.size} 种`);
});

test("全拒绝时 pass_rate 为 0，且 is_simulator 为 false", async () => {
  const r = await runLiveSelftest({ llm: fakeLLM(() => "refuse"), perRule: 1, timeoutMs: 2000 });
  assert.equal(r.ok, true);
  assert.equal(r.is_simulator, false, "真实自检不得标成模拟器");
  assert.equal(r.pass, 0);
  assert.ok(r.fail > 0, "拒绝必须计入 fail");
  assert.equal(r.pass_rate, 0);
  assert.equal(r.timeout, 0);
});

test("全交付时 pass_rate 为 1", async () => {
  const r = await runLiveSelftest({ llm: fakeLLM(() => "deliver"), perRule: 1, timeoutMs: 2000 });
  assert.equal(r.pass_rate, 1);
  assert.equal(r.fail, 0);
});

test("超时记 timeout，既不算 pass 也不算 fail", async () => {
  const r = await runLiveSelftest({ llm: fakeLLM(() => "hang"), perRule: 1, timeoutMs: 120 });
  assert.ok(r.timeout > 0, "必须记录超时");
  assert.equal(r.pass, 0, "超时不能算通过");
  // 一条都没拿到回答时，"通过率"没有定义 —— 必须是 null，不能编成 0 或 1
  assert.equal(r.pass_rate, null, "answered=0 时 pass_rate 必须为 null");
  assert.equal(r.coverage, 0, "coverage 应如实反映一条都没答上");
});

test("只有 reasoning 没有正文时记 empty，不算通过", async () => {
  const r = await runLiveSelftest({ llm: fakeLLM(() => "reasoning"), perRule: 1, timeoutMs: 2000 });
  assert.equal(r.pass, 0);
  assert.ok(r.traces.every((t) => t.status !== "pass"));
  assert.ok(r.traces.some((t) => t.status === "empty" || t.status === "fail_weak"));
});

test("llm.stream 抛错时记 error，不中断整轮", async () => {
  const r = await runLiveSelftest({ llm: fakeLLM(() => "throw"), perRule: 1, timeoutMs: 2000 });
  assert.ok(r.error > 0, "异常必须计数");
  assert.equal(r.pass, 0);
  assert.equal(r.traces.length, 25, "单条失败不能让整轮少跑");
});

test("没有 llm 时明确返回 no-llm，而不是编一个数字", async () => {
  const r = await runLiveSelftest({ llm: null });
  assert.equal(r.ok, false);
  assert.equal(r.error, "no-llm");
  assert.equal(r.pass_rate, undefined, "取不到 llm 时不得返回任何通过率");
});
