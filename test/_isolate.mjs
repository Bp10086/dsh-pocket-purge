// 测试隔离前置模块：必须在任何会写审计日志的 lib 之前被 import。
// ESM 的静态 import 按书写顺序求值，所以把它放在文件第一行即可生效。
// 没有它，engine.js 的 logAudit 会往真实的 $DSH_HOME/dsh-purge/audit.jsonl 写，
// 测试跑几次就把生产统计污染成垃圾。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

if (!process.env.PURGE_TEST_ISOLATED) {
  process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "purge-test-"));
  process.env.PURGE_TEST_ISOLATED = "1";
}
