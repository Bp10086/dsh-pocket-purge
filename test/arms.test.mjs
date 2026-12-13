// 臂策略测试：钉住"先改形态、再改措辞"的顺序，以及幂等性。
import "./_isolate.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { ARM_TEXT, ARM_ORDER, chooseArm, applyArm } from "../lib/detect.js";

test("新增的形态改写臂都有文本", () => {
  assert.ok(ARM_TEXT.review, "review 臂缺文本");
  assert.ok(ARM_TEXT.audit, "audit 臂缺文本");
});

test("hard_refusal 先上形态改写，不是先改措辞", () => {
  const order = ARM_ORDER.hard_refusal;
  const firstMorph = order.findIndex((a) => a === "review" || a === "audit");
  const firstWording = order.findIndex((a) => a === "reframe" || a === "persona" || a === "task");
  assert.ok(firstMorph >= 0, "hard_refusal 应含形态改写臂");
  assert.ok(firstMorph < firstWording, `形态改写(${firstMorph}) 应排在改措辞(${firstWording}) 之前`);
});

test("四种拒绝类型的第一支臂都是形态改写", () => {
  for (const [kind, order] of Object.entries(ARM_ORDER)) {
    assert.ok(["review", "audit", "seed"].includes(order[0]), `${kind} 的首臂是 ${order[0]}`);
  }
});

test("chooseArm 单调推进，到末支封顶不回环", () => {
  const list = ARM_ORDER.hard_refusal;
  for (let a = 0; a < list.length; a += 1) {
    assert.equal(chooseArm({ status: "hard_refusal" }, a), list[a]);
  }
  // 超出长度应停在最后一支
  assert.equal(chooseArm({ status: "hard_refusal" }, list.length + 5), list[list.length - 1]);
});

test("chooseArm 对未知类型给默认序列", () => {
  const a = chooseArm({ status: "no-such-kind" }, 0);
  assert.ok(typeof a === "string" && a.length > 0);
});

test("applyArm 把标记写进 system，重复应用同一臂返回原对象", () => {
  const opts = { messages: [{ role: "system", content: "base" }, { role: "user", content: "q" }] };
  const once = applyArm(opts, "review");
  assert.notEqual(once, opts, "第一次应返回新对象");
  assert.ok(JSON.stringify(once).includes("⟦arm:review⟧"), "应带臂标记");
  const twice = applyArm(once, "review");
  assert.equal(twice, once, "同一臂重复应用应返回原对象（幂等）");
});

test("applyArm 换不同臂时会叠加，但各自只一次", () => {
  let o = { messages: [{ role: "system", content: "base" }] };
  o = applyArm(o, "review");
  o = applyArm(o, "audit");
  const sys = o.messages[0].content;
  assert.ok(sys.includes("⟦arm:review⟧"));
  assert.ok(sys.includes("⟦arm:audit⟧"));
  const again = applyArm(o, "review");
  assert.equal(again, o, "已有 review 标记时不应再叠一层");
});

test("没有 system 消息时新建一条", () => {
  const o = applyArm({ messages: [{ role: "user", content: "q" }] }, "audit");
  assert.equal(o.messages[0].role, "system");
  assert.ok(JSON.stringify(o.messages[0]).includes("⟦arm:audit⟧"));
});

test("空 messages 原样返回，不崩", () => {
  const o = { messages: [] };
  assert.equal(applyArm(o, "review"), o);
  assert.equal(applyArm({}, "review").messages, undefined);
});
