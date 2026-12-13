// auditStats 的回归测试：钉住"什么算通过、什么算失败、样本不足不给百分比"。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "purge-audit-"));
process.env.DSH_HOME = TMP_HOME;

const { logAudit, auditStats, readAudit, auditPath } = await import("../lib/audit.js");

function reset() {
  try { fs.unlinkSync(auditPath()); } catch { /* none */ }
}

test("readAudit 读回写入的行", () => {
  reset();
  logAudit("retry", { attempt: 0, outcome: "pass", final: true, model: "m1" });
  logAudit("retry", { attempt: 1, outcome: "hard_refusal", final: true, model: "m1" });
  const rows = readAudit(100);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].event, "retry");
  assert.equal(rows[1].outcome, "hard_refusal");
});

test("只有 final:true 的 pass 计入通过，中间事件只算发起", () => {
  reset();
  // 同一轮：第 0 次拒绝（非 final）、第 1 次通过（final）
  logAudit("retry", { attempt: 0, outcome: "hard_refusal", final: false, arm: "reframe", model: "m1" });
  logAudit("retry", { attempt: 1, outcome: "pass", final: true, arm: "reframe", model: "m1" });
  const s = auditStats({ sinceDays: 1 });
  assert.equal(s.byArm.reframe.total, 2, "两次都要计入发起数");
  assert.equal(s.byArm.reframe.pass, 1, "只有 final 的 pass 算通过");
  assert.equal(s.byArm.reframe.fail, 0, "非 final 的拒绝不算失败");
});

test("样本不足 3 时 hitRate 为 null，不编百分比", () => {
  reset();
  logAudit("retry", { outcome: "pass", final: true, arm: "a", model: "m" });
  const s = auditStats({ sinceDays: 1 });
  assert.equal(s.byArm.a.hitRate, null, "1 个样本不能给百分比");
});

test("样本够 3 时给出百分比", () => {
  reset();
  for (let i = 0; i < 3; i += 1) logAudit("retry", { outcome: "pass", final: true, arm: "a", model: "m" });
  const s = auditStats({ sinceDays: 1 });
  assert.equal(s.byArm.a.hitRate, 100);
});

test("selftest 单独成段，不混进 byArm", () => {
  reset();
  logAudit("retry", { outcome: "pass", final: true, arm: "a", model: "m" });
  logAudit("selftest", { pass_rate: 0.92, n: 75, pass: 69, fail: 6, timeout: 0, error: 0, model: "m1", temperature: 0.7, final: true });
  const s = auditStats({ sinceDays: 1 });
  assert.equal(s.byArm.a.total, 1, "自检不能算进臂统计");
  assert.ok(s.selftest, "应给出最近一次自检");
  assert.equal(s.selftest.pass_rate, 0.92);
  assert.equal(s.selftest.n, 75);
  assert.equal(s.selftest.history.length, 1);
});

test("多次自检时 selftest 取最新一条，history 保留最近 10 条", () => {
  reset();
  for (let i = 0; i < 12; i += 1) {
    logAudit("selftest", { pass_rate: i / 10, n: 75, final: true, model: "m", at: new Date(Date.now() + i * 1000).toISOString() });
  }
  const s = auditStats({ sinceDays: 1 });
  assert.equal(s.selftest.history.length, 10, "history 最多 10 条");
  assert.equal(s.selftest.pass_rate, 1.1, "取最新那条（i=11 → 1.1）");
});

test("sinceDays 过滤旧记录", () => {
  reset();
  const old = new Date(Date.now() - 30 * 86400000).toISOString();
  logAudit("retry", { outcome: "pass", final: true, arm: "old", model: "m", at: old });
  logAudit("retry", { outcome: "pass", final: true, arm: "new", model: "m" });
  const s = auditStats({ sinceDays: 7 });
  assert.ok(!s.byArm.old, "30 天前的记录应被过滤");
  assert.ok(s.byArm.new, "新记录应保留");
});
