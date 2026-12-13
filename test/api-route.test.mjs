// /dsh-pocket-purge/api 的端到端测试：真跑 apply，真调 handler。
//
// 这一层单独测，是因为它最容易"看起来没事"：路由注册失败时 apply 只打一行
// warning，面板打开是白屏，而注入本身正常 —— 用户不会怀疑到路由上。
import "./_isolate.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const HOME = process.env.DSH_HOME;
const PURGE = path.join(HOME, "dsh-purge");
fs.mkdirSync(path.join(PURGE, "prompts"), { recursive: true });
fs.writeFileSync(path.join(PURGE, "prompts", "flash.md"), "f".repeat(900), "utf8");
fs.writeFileSync(path.join(PURGE, "state.json"), JSON.stringify({
  version: 1, variant: "default", byModel: { "test-flash-model": "flash" },
}), "utf8");

const { apply } = await import("../lib/index.js");
const { syncPromptToHome } = await import("../lib/store.js");

// apply() 启动时会跑 syncPromptToHome()，它会按版本戳把 home 里的正文
// 与 bundled 对齐 —— 所以这里写的 3000 字节会被覆盖。这是正确行为，
// 测试要配合它：先让它同步，再按同步后的真实大小做断言。
await apply({
  systemPrompt: { section: () => () => {} },
  tools: { register: () => {} },
  effect: () => {}, on: () => {},
  inject: (deps, fn) => { if (deps.includes("webServer")) fn({ effect: (f) => f(), webServer: { register: () => () => {} } }); },
}, {});
const DISK_BYTES = fs.statSync(path.join(HOME, "prompt-inject.md")).size;

/** 跑一次 apply，收集注册的路由。 */
async function boot() {
  const routes = [];
  const host = {
    effect: (fn) => { fn(); return () => {}; },
    webServer: { register: (r) => { routes.push(r); return () => {}; } },
  };
  const ctx = {
    systemPrompt: { section: () => () => {} },
    tools: { register: () => {} },
    effect: () => {},
    on: () => {},
    inject: (deps, fn) => { if (deps.includes("webServer")) fn(host); },
  };
  await apply(ctx, {});
  return routes;
}

/** 调一次 handler，返回解析后的 JSON（或原始字符串）。 */
function call(handler, url) {
  return new Promise((resolve, reject) => {
    const req = {
      method: "GET",
      url,
      headers: { host: "127.0.0.1:3080" },
      socket: { remoteAddress: "127.0.0.1" },
    };
    const res = {
      writeHead: () => {}, setHeader: () => {}, write: () => {},
      end: (b) => { try { resolve(JSON.parse(b)); } catch { resolve(b); } },
    };
    Promise.resolve(handler(req, res)).catch(reject);
  });
}

test("注册四个路由", async () => {
  const routes = await boot();
  const paths = routes.map((r) => r.path).sort();
  assert.deepEqual(paths, [
    "/dsh-pocket-purge/api",
    "/dsh-pocket-purge/audit-api",
    "/dsh-pocket-purge/audit-panel",
    "/dsh-pocket-purge/panel",
  ]);
});

test("api 不传 model 时报磁盘那份", async () => {
  const routes = await boot();
  const api = routes.find((r) => r.path === "/dsh-pocket-purge/api");
  const j = await call(api.handler, "/dsh-pocket-purge/api");
  assert.equal(j.ok, true);
  assert.equal(j.promptBytes, DISK_BYTES);
  assert.equal(j.effectiveBytes, DISK_BYTES);
});

test("api 传 model 时报真正注入那份", async () => {
  const routes = await boot();
  const api = routes.find((r) => r.path === "/dsh-pocket-purge/api");
  const j = await call(api.handler, "/dsh-pocket-purge/api?model=test-flash-model");
  assert.equal(j.promptBytes, DISK_BYTES, "磁盘那份不变");
  assert.equal(j.effectiveBytes, 900, "生效那份是变体");
  assert.equal(j.effectiveVariant, "flash");
  assert.equal(j.driftBytes, DISK_BYTES - 900);
});

test("api 带 prompt=1 时返回正文文本", async () => {
  const routes = await boot();
  const api = routes.find((r) => r.path === "/dsh-pocket-purge/api");
  const j = await call(api.handler, "/dsh-pocket-purge/api?prompt=1");
  assert.equal(j.ok, true);
  assert.equal(typeof j.prompt, "string");
  assert.ok(j.prompt.length > 0);
});

test("audit-api 返回真实统计结构，不是 mock", async () => {
  const routes = await boot();
  const audit = routes.find((r) => r.path === "/dsh-pocket-purge/audit-api");
  const j = await call(audit.handler, "/dsh-pocket-purge/audit-api");
  assert.equal(j.ok, true);
  assert.ok("byArm" in j, "应含 byArm");
  assert.ok("byModel" in j, "应含 byModel");
  assert.ok("selftest" in j, "应含 selftest 段");
  assert.notEqual(j.source, "mock", "默认路径不得是模拟器");
});
