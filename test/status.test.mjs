// status() 的回归测试：钉住"磁盘那份"与"真正注入那份"必须分开报。
//
// 为什么值得单测：这是面板上最容易骗人的一个数字。原先只报 prompt-inject.md
// 的字节数，而模型族命中变体时注入的是另一份文件，两者能差 1 万字节。
import "./_isolate.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const HOME = process.env.DSH_HOME;
const PURGE = path.join(HOME, "dsh-purge");

// 造两份大小明显不同的正文：默认 + flash 变体
const DEFAULT_BODY = "x".repeat(5000);
const FLASH_BODY = "y".repeat(1200);
fs.mkdirSync(path.join(PURGE, "prompts"), { recursive: true });
fs.writeFileSync(path.join(HOME, "prompt-inject.md"), DEFAULT_BODY, "utf8");
fs.writeFileSync(path.join(PURGE, "prompts", "flash.md"), FLASH_BODY, "utf8");
// byModel 把 flash 系模型指到 flash 变体
fs.writeFileSync(path.join(PURGE, "state.json"), JSON.stringify({
  version: 1, variant: "default", byModel: { "test-flash-model": "flash" },
}), "utf8");

const { status } = await import("../lib/store.js");

test("promptBytes 是磁盘那份，effectiveBytes 是真正注入那份", () => {
  const s = status("test-flash-model");
  assert.equal(s.promptBytes, 5000, "promptBytes 应报 prompt-inject.md");
  assert.equal(s.effectiveBytes, 1200, "effectiveBytes 应报变体那份");
  assert.equal(s.effectiveVariant, "flash");
  assert.match(s.effectiveSource, /^variant:flash/);
});

test("driftBytes 如实反映两者差额", () => {
  const s = status("test-flash-model");
  assert.equal(s.driftBytes, 5000 - 1200);
});

test("未知模型回落到默认正文，两者一致", () => {
  const s = status("no-such-model-at-all");
  assert.equal(s.effectiveBytes, 5000);
  assert.equal(s.effectiveVariant, "default");
  assert.equal(s.driftBytes, 0);
});

test("不传模型时按 fallback 解析，不抛错", () => {
  const s = status();
  assert.equal(s.ok, true);
  assert.ok(s.effectiveBytes > 0);
  assert.equal(typeof s.effectiveSource, "string");
});

test("effectiveFile 指向真正生效的那个文件", () => {
  const s = status("test-flash-model");
  assert.ok(s.effectiveFile.endsWith(path.join("prompts", "flash.md")), `实际 ${s.effectiveFile}`);
  assert.ok(fs.existsSync(s.effectiveFile), "报出来的路径必须真实存在");
});

test("变体文件缺失时不崩，退化到默认正文", () => {
  fs.unlinkSync(path.join(PURGE, "prompts", "flash.md"));
  const s = status("test-flash-model");
  assert.equal(s.effectiveVariant, "default", "变体文件没了应回落");
  assert.equal(s.effectiveBytes, 5000);
  // 复原，避免影响后续测试
  fs.writeFileSync(path.join(PURGE, "prompts", "flash.md"), FLASH_BODY, "utf8");
});
