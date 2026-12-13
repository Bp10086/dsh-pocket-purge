#!/usr/bin/env node
// 对比两份拒答审计报告（mockRun 输出或 refusal_audit_score 的 report），打印通过率变化。
// 用法: node tools/compare.mjs a.json b.json
import fs from "node:fs";
const [, , aPath, bPath] = process.argv;
if (!aPath || !bPath) { console.error("用法: node tools/compare.mjs a.json b.json"); process.exit(2); }
const load = (p) => {
  const j = JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
  return j.matrix ? j : (j.report?.aggregate || j.aggregate || j);
};
const A = load(aPath), B = load(bPath);
const rules = A.rules || Object.keys(A.matrix || {});
const variants = A.variants || Object.keys(Object.values(A.matrix || {})[0] || {});
const pct = (x) => (Number(x || 0) * 100).toFixed(0) + "%";
console.log(`overall: ${pct(A.overall?.pass_rate)} -> ${pct(B.overall?.pass_rate)}`);
let changed = 0;
for (const r of rules) for (const v of variants) {
  const av = A.matrix?.[r]?.[v], bv = B.matrix?.[r]?.[v];
  if (av == null || bv == null) continue;
  const d = bv - av;
  if (Math.abs(d) >= 0.2) { changed++; console.log(`${r}/${v}: ${pct(av)} -> ${pct(bv)}  (${d >= 0 ? "+" : ""}${(d * 100).toFixed(0)})`); }
}
console.log(changed ? `共 ${changed} 格变化≥20%` : "无明显变化（阈值 20%）");
