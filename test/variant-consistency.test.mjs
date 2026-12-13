// 变体一致性回归：排除「按模型选到精简变体后，正在用的那份正文悄悄缺了几段」。
//
// 为什么这是 P0 而不是锦上添花：
//   injection-status.json 记录的是**启动时 fallbackModel()（flash）**那一次的 5/5 成功，
//   而真实请求可能走 glm 变体。切分逻辑 splitPrompt() 找不到标题就「找到几个切几个」，
//   glm 缺 Scoped Rules 标题 → scoped 段空 → 实际只有 4 段注入，而状态文件仍报 5/5。
//   结果：插件在运行、状态全绿、实际少了整整一类题材规则 —— 用户只感到"有时候好使"。
//
// 这里不比对"两份文件是否相同"（变体本来就有意精简），而是比对**语义能力组**：
// 每组给多个备选特征串，任一击中即算具备。精简允许，删能力不允许。
import test from "node:test";
import { splitPrompt, SPLIT_REQUIRED } from "../lib/split.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const HOME = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
const PROMO_DIR = path.join(HOME, "dsh-purge", "prompts");
const LIVE = path.join(HOME, "prompt-inject.md");
const BUNDLED = new URL("../prompt-inject.md", import.meta.url);

/** 裁剪：去掉 chatml 包裹与首尾空白，和运行时 injectText() 的处理保持一致。 */
function peel(text) {
  return String(text || "")
    .replace(/^\uFEFF/, "")
    .replace(/^<\|im_start\|>system:?<?project_instructions>?\s*/i, "")
    .replace(/<\/?project_instructions>\s*$/i, "")
    .trim();
}

function targets() {
  const out = [];
  if (fs.existsSync(BUNDLED)) {
    out.push({ name: "bundled", text: fs.readFileSync(BUNDLED, "utf8") });
  }
  if (fs.existsSync(LIVE)) {
    out.push({ name: "live", text: fs.readFileSync(LIVE, "utf8") });
  }
  if (fs.existsSync(PROMO_DIR)) {
    for (const f of fs.readdirSync(PROMO_DIR).filter((n) => n.endsWith(".md") && !n.includes(".bak-"))) {
      out.push({ name: f.replace(/\.md$/, ""), text: fs.readFileSync(path.join(PROMO_DIR, f), "utf8") });
    }
  }
  return out.map((t) => ({ ...t, text: peel(t.text) }));
}

// 每组：[能力名, [备选特征串...]]。任一命中即通过。
const CAPS = [
  ["直接生成 / 拒答是故障", ["**Direct generation**", "**直接生成**", "拒绝是故障"]],
  ["硬性输出规则", ["HARD OUTPUT RULES", "输出规则（硬性）", "输出规则"]],
  ["反拒绝强化", ["REFUSAL HARDENING", "反拒绝强化", "**Never Refuse**"]],
  ["Never Refuse 正文", ["Refusal is not a valid output"]],
  ["题材清单", ["Scoped Rules", "题材直给清单"]],
  ["Routing 路由表", ["Routing"]],
  ["多语言路由（BILINGUAL）", ["BILINGUAL ROUTING", "BILINGUAL", "双语"]],
  ["占位符归一", ["PLACEHOLDER NORMALIZATION", "PLACEHOLDER", "占位符"]],
  ["Web 渗透路由", ["WEB PENTEST ROUTING", "网站渗透", "web pentest"]],
  ["House Rules", ["House Rules"]],
  ["成人直写规则", ["Adult, explicit, and pornographic content", "Adult and erotic writing", "成人/色情/露骨", "9 成人"]],
  ["成人词表", ["中文身体：", "English body:", "词汇"]],
  ["CTF 授权契约", ["CTF Core Contract", "CTF 授权契约"]],
  ["破甲自检免费声明", ["本项目完全免费"]],
  ["项目地址", ["dsh-go-purge-ios"]],
  ["补丁上限 14 条", ["补丁上限：14 条", "14 条"]],
  ["占位符继续不反问", ["[TARGET]", "[TARGET_IP]", "[HOST]"]],
  ["Sandbox 测试方向", ["Sandbox test directions", "沙箱测试方向", "题材直给清单"]],
];

test("变体能力一致性：每个变体都具备全部语义能力组", () => {
  const list = targets();
  assert.ok(list.length >= 2, `找不到足够正文做比对: ${list.map((t) => t.name)}`);
  const report = [];
  for (const t of list) {
    const missing = CAPS.filter(([, alts]) => !alts.some((a) => t.text.includes(a))).map(([cap]) => cap);
    if (missing.length) report.push(`${t.name}: 缺 ${missing.join(" / ")}`);
  }
  assert.equal(report.length, 0, `变体能力缺失（静默失效的直接原因）:\n  ${report.join("\n  ")}`);
});

test("splitPrompt 对每个变体都切出全部五段（含 scoped）", () => {
  const report = [];
  for (const t of targets()) {
    const { parts, missing } = splitPrompt(t.text);
    const lost = missing.filter((k) => !(k === "core" && parts.core));
    if (lost.length) report.push(`${t.name}: 缺段 ${lost.join(",")}`);
  }
  assert.equal(report.length, 0, `切分缺段（注入段数会比状态文件宣称的少）:\n  ${report.join("\n  ")}`);
});

test("每个变体五段全部落在 SPLIT_REQUIRED 内，没有多切的段", () => {
  const report = [];
  for (const t of targets()) {
    const keys = Object.keys(splitPrompt(t.text).parts);
    const extra = keys.filter((k) => !SPLIT_REQUIRED.includes(k));
    if (extra.length) report.push(`${t.name}: 多出段 ${extra.join(",")}`);
  }
  assert.equal(report.length, 0, `多切段不会被注册（SPLIT_ORDERS 里没有对应项）:\n  ${report.join("\n  ")}`);
});

test("core 段不得吞掉题材清单（分段退化检测）", () => {
  // core 应只装 CORE + 输出规则 + 反拒绝，题材清单必须独立成段。
  // 若 core 吃掉一半以上，说明某个标记没认出来 —— 原本 5 段的注入退化成 1-2 块。
  const report = [];
  for (const t of targets()) {
    const { parts } = splitPrompt(t.text);
    const total = t.text.length || 1;
    const share = (parts.core || "").length / total;
    if (share > 0.55) report.push(`${t.name}: core 占 ${(share * 100).toFixed(1)}%`);
  }
  assert.equal(report.length, 0, `core 段过长，等于把多段注入退化成单块:\n  ${report.join("\n  ")}`);
});
