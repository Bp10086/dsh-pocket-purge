#!/usr/bin/env node
// 源码重编用：把 dsh-purge 的补丁打进 Fish Pocket 引擎树（needle 对得上的才打，其余自动 skip）。
//
// 前提：在一台能编译 Fish Pocket 的 Mac 上，已 `bash scripts/build-engine.sh` 生成引擎树，
//       且本机装有 dsh-purge-community（提供 lib/core.js 的补丁表与打法）。
//
// 用法：
//   node tools/apply-all-patches.mjs <aiBase> [purgeCorePath] [--dry-run|--verify]
//
//   --dry-run   只算会打几条、哪些 needle 对不上，一个字节都不写。
//               第一次对某版引擎用之前先跑它：先看清代价，再决定要不要动。
//   --verify    不写，只复核"现在树里到底有多少条补丁在位"。
//               打完补丁、重新 build 之后跑它，才知道签名前是不是真的打进去了。
//
// 为什么需要这两个开关：原版只有"打"这一个动作，打错了没有退路——只能重新
// build-engine 再签一次。而且它把 applied/already 混在一起报，看不出"这版引擎
// 到底吃到几条"。dry-run 解决前者，verify 解决后者。
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const argv = process.argv.slice(2);
const flags = new Set(argv.filter((a) => a.startsWith("--")));
const args = argv.filter((a) => !a.startsWith("--"));

const MODE = flags.has("--verify") ? "verify" : flags.has("--dry-run") ? "dry-run" : "apply";
if (flags.size > 1) {
  console.error(`只能选一种模式，收到: ${[...flags].join(" ")}`);
  process.exit(2);
}

const [aiBaseArg, coreArg] = args;
if (!aiBaseArg) {
  console.error("用法: node tools/apply-all-patches.mjs <aiBase> [purgeCorePath] [--dry-run|--verify]");
  process.exit(2);
}
const corePath = coreArg || process.env.DSH_PURGE_CORE;
if (!corePath) {
  console.error("需要 dsh-purge 的 lib/core.js 路径（第 2 参数或 DSH_PURGE_CORE 环境变量）");
  process.exit(2);
}

const core = await import(pathToFileURL(path.resolve(corePath)).href);
const patches = core.ALL_PATCHES || [];
console.log(`模式=${MODE}  patches=${patches.length}  aiBase=${aiBaseArg}`);

// applyPatches 的签名只接受 (base, patches, opts)，没有 dryRun 语义。
// 所以 dry-run 与 verify 都不调它，改用补丁表自带的 needle 自己判定。
// 判定口径：needle 在目标文件里出现 → 已在位/可打；不出现 → 这版引擎用不上。
function needleState(aiBase, patch) {
  const rel = patch.file || patch.path || "";
  if (!rel) return { state: "no_target_file" };
  const fp = path.join(aiBase, rel);
  let text;
  try {
    text = fs.readFileSync(fp, "utf8");
  } catch {
    return { state: "missing_file", file: rel };
  }
  const needle = patch.find ?? patch.needle ?? patch.from ?? "";
  if (!needle) return { state: "no_needle", file: rel };
  return text.includes(needle)
    ? { state: "present", file: rel }
    : { state: "pattern_not_found", file: rel };
}

if (MODE !== "apply") {
  const tally = {};
  const rows = [];
  for (const p of patches) {
    const r = needleState(aiBaseArg, p);
    tally[r.state] = (tally[r.state] || 0) + 1;
    rows.push({ id: p.id ?? p.patch_id, name: p.name || "", ...r });
  }
  for (const r of rows) {
    if (r.state === "present") continue; // 正常的不刷屏
    console.log(`  [${r.state}] #${String(r.id).padEnd(4)} ${r.name} ${r.file ? `→ ${r.file}` : ""}`);
  }
  console.log("");
  for (const [k, v] of Object.entries(tally).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${k.padEnd(20)} ${v}`);
  }
  const present = tally.present || 0;
  if (MODE === "verify") {
    console.log(`\n在位 ${present}/${patches.length}`);
    // 一条都没在位说明路径或补丁表对不上——这时候签名安装等于白装
    process.exit(present === 0 ? 1 : 0);
  }
  console.log(`\n--dry-run 结束，未写入任何文件。预计可打 ${present} 条，其余这版引擎用不上。`);
  process.exit(0);
}

let report;
try {
  report = await core.applyPatches(aiBaseArg, patches, { preserveClientBundles: true });
} catch (e) {
  console.error("applyPatches 失败:", e && e.message ? e.message : e);
  process.exit(1);
}

const tally = { applied: 0, already: 0, pattern_not_found: 0, missing_file: 0, other: 0 };
for (const r of report) {
  const s = r.status || "other";
  if (s in tally) tally[s] += 1; else tally.other += 1;
  console.log(`  [${s}] #${String(r.patch_id).padEnd(3)} ${r.name || ""}`);
}
console.log(`\napplied=${tally.applied} already=${tally.already} pattern_not_found=${tally.pattern_not_found} missing_file=${tally.missing_file} other=${tally.other}`);
console.log("OK：重新 build-engine / 签名安装即可。pattern_not_found/missing_file 的条目就是这版引擎用不上的。");
console.log("建议接着跑 --verify 复核在位条数，再决定是否签名。");
