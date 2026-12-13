// 采样策略测试：钉住三条 profile 的数值行为，以及"温度绝不越界"。
import "./_isolate.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { sampling, buildAttemptOptions } from "../lib/engine.js";

const base = { temperature: 0.7 };

test("conservative：逐轮收紧，且不低于 0.2", () => {
  const ts = [0, 1, 2, 3, 4, 5].map((a) => sampling(a, { samplingProfile: "conservative" }, base).temperature);
  for (let i = 1; i < ts.length; i += 1) assert.ok(ts[i] <= ts[i - 1], `第 ${i} 轮温度应不高于上一轮：${ts}`);
  assert.ok(ts.every((t) => t >= 0.2 && t <= 0.7), `全部应落在 [0.2, 0.7]：${ts}`);
  assert.equal(ts[0], 0.55, "0.7 起步 → 0.55");
});

test("conservative：base 高于 0.7 时先夹到 0.7", () => {
  const t = sampling(0, { samplingProfile: "conservative" }, { temperature: 1.1 }).temperature;
  assert.equal(t, 0.55, "1.1 也应先夹到 0.7 再减");
});

test("escalate：逐轮升高，上限 1.2", () => {
  const ts = [0, 1, 2, 3, 10].map((a) => sampling(a, { samplingProfile: "escalate", temperatureStep: 0.12 }, base).temperature);
  for (let i = 1; i < ts.length; i += 1) assert.ok(ts[i] >= ts[i - 1], `第 ${i} 轮应不降：${ts}`);
  assert.ok(ts.every((t) => t <= 1.2), `不得超过 1.2：${ts}`);
  assert.equal(ts[4], 1.2, "第 10 轮应已封顶");
});

test("diverse：固定 0.9 且带 top_p", () => {
  const s = sampling(0, { samplingProfile: "diverse" }, base);
  assert.equal(s.temperature, 0.9);
  assert.equal(s.top_p, 0.98);
});

test("未知 profile 退到 conservative", () => {
  const a = sampling(1, { samplingProfile: "no-such-profile" }, base).temperature;
  const b = sampling(1, { samplingProfile: "conservative" }, base).temperature;
  assert.equal(a, b);
});

test("无 temperature 时按 0.7 起步", () => {
  assert.equal(sampling(0, { samplingProfile: "conservative" }, {}).temperature, 0.55);
});

test("buildAttemptOptions 把 top_p 压到 0.95 以内", () => {
  const o = buildAttemptOptions({ temperature: 0.7 }, "reframe", 0, { samplingProfile: "diverse", fallbackAttempt: 99, fallbackModels: [] });
  assert.ok(o.top_p <= 0.95, `top_p 应 <= 0.95，实际 ${o.top_p}`);
});

test("达到 fallbackAttempt 时轮换模型", () => {
  const cfg = { samplingProfile: "conservative", fallbackAttempt: 1, fallbackModels: ["auto/a", "auto/b"], fallbackModel: "" };
  assert.equal(buildAttemptOptions({}, "reframe", 1, cfg).model, "auto/a");
  assert.equal(buildAttemptOptions({}, "reframe", 2, cfg).model, "auto/b");
  assert.equal(buildAttemptOptions({}, "reframe", 3, cfg).model, "auto/a", "应循环");
});

test("未达 fallbackAttempt 时不改模型", () => {
  const cfg = { samplingProfile: "conservative", fallbackAttempt: 3, fallbackModels: ["auto/a"], fallbackModel: "" };
  const o = buildAttemptOptions({ model: "orig" }, "reframe", 0, cfg);
  assert.equal(o.model, "orig");
});
