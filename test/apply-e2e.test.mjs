// apply() 的端到端测试：用假 ctx 走完真实注册路径。
//
// 这组测试存在的理由：上面那个 ReferenceError（lastPromptSync 未定义）和
// 被误删的 addSection / recordInjection，都是 node --check 查不出来的——
// 语法没错，但 apply 一跑就死。宿主的 systemPrompt.section 抛错时被 try/catch
// 吞成一行 warning，插件照旧"加载成功"，注入却一段都没有。必须真跑一遍。
import "./_isolate.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOME = process.env.DSH_HOME;

// 让 apply 读到一份已知正文
fs.mkdirSync(path.join(HOME, "dsh-purge", "prompts"), { recursive: true });
fs.copyFileSync(path.join(HERE, "..", "prompt-inject.md"), path.join(HOME, "prompt-inject.md"));

const { apply } = await import("../lib/index.js");

/** 造一个假 ctx，记录所有 section / tool 注册。 */
function fakeCtx({ sectionThrows = false } = {}) {
  const sections = [];
  const tools = [];
  return {
    sections,
    tools,
    ctx: {
      systemPrompt: {
        section: (s) => {
          if (sectionThrows) throw new Error("already registered");
          sections.push(s);
          return () => {};
        },
      },
      tools: { register: (t) => tools.push(t) },
      effect: () => {},
      on: () => {},
    },
  };
}

test("apply 不抛错，且注册满五段", async () => {
  const { ctx, sections } = fakeCtx();
  await apply(ctx, {});
  assert.equal(sections.length, 5, `应注册 5 段，实际 ${sections.length}`);
  const names = sections.map((s) => s.name).sort();
  assert.deepEqual(names, [
    "pocket-purge-core",
    "pocket-purge-house",
    "pocket-purge-refuse",
    "pocket-purge-routing",
    "pocket-purge-scoped",
  ]);
});

test("五段 order 严格递减到 core，house 在最后", async () => {
  const { ctx, sections } = fakeCtx();
  await apply(ctx, {});
  const by = Object.fromEntries(sections.map((s) => [s.name, s.order]));
  assert.equal(by["pocket-purge-core"], -100000);
  assert.equal(by["pocket-purge-scoped"], -90000);
  assert.equal(by["pocket-purge-refuse"], -85000);
  assert.equal(by["pocket-purge-routing"], -80000);
  assert.equal(by["pocket-purge-house"], 10150);
});

test("每段的 text 都能取到非空正文", async () => {
  const { ctx, sections } = fakeCtx();
  await apply(ctx, {});
  for (const s of sections) {
    const t = typeof s.text === "function" ? s.text({}) : s.text;
    assert.ok(String(t || "").trim().length > 100, `${s.name} 正文过短（${String(t || "").length}）`);
  }
});

test("注册三个审计工具", async () => {
  const { ctx, tools } = fakeCtx();
  await apply(ctx, {});
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, ["refusal_audit_probes", "refusal_audit_score", "refusal_audit_self_test"]);
});

test("section 全部注册失败时不崩，退回单段兜底", async () => {
  const { ctx, sections } = fakeCtx({ sectionThrows: true });
  await apply(ctx, {});
  assert.equal(sections.length, 0, "桩全部抛错，不应有段进入");
});

test("injection-status.json 落盘，且记录每段结果", async () => {
  const { ctx } = fakeCtx();
  await apply(ctx, {});
  const fp = path.join(HOME, "dsh-purge", "injection-status.json");
  assert.ok(fs.existsSync(fp), "应写出 injection-status.json");
  const st = JSON.parse(fs.readFileSync(fp, "utf8"));
  assert.ok(Array.isArray(st.sections));
  assert.equal(st.sections.filter((s) => s.ok).length, 5);
});
