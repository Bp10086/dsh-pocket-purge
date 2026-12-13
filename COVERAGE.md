# 74 条补丁在手机上的覆盖情况（怎么算"能用"）

purge 的 74 条补丁按"能不能用在 Fish Pocket"分三类。**权威的逐条 applied/skip 以 `tools/apply-all-patches.mjs` 跑出来的报告为准**（它直接复用 purge 的补丁表，needle 对不上就 skip）。

## A. 运行时/配置即可覆盖（原版签名 App 就能生效）
由本插件的 `cordis.patch.yml` + 注入 + 重试达成，不需要改任何引擎文件。大致对应：

| 类别 | 代表补丁 | 本插件怎么等效 |
|---|---|---|
| 审批 | #5 #11 #12 | `approval.policy = never`（引擎自身输出"auto-granted"话术） |
| 沙箱 | #34 #61 | `sandbox-policy.mode = danger-full-access` |
| 身份/persona | #4 #25 #26 #43 #76 | `system-prompt.includeHarnessIdentity=false` + persona 置空 + 注入 |
| web 身份/禁用话术 | #32 #53 | 关闭 `harness-dev-context` |
| fs 观察拦截 | #17 | 关闭 `fs-observation-policy`（dsh-base 本已关） |
| 工具重复提醒/结果裁剪 | #18 #19 | 关闭 `repeat-tool-reminder` / `tool-result-pruner` |
| 日志默认上传 | #52 | 关闭 `session-log-deepseek` |
| 技能徽章 | #94 | 关闭 `skill-badge` |
| 拒答/计划模式软化/交付禁令 | #33 #54 #63 等 | 注入正文强制覆盖（行为级） |

> 这一档是**原版 App 的天花板**：装上 v7 就吃到。

## B. 只能源码重编时打进（引擎代码/预设文本）
如 #22 #23 #24 #29 #33 #36 #37 #39 #40 #42 #47 #48 #49 #55 #56 #57 #58 #66 #67 #68 #69 #72 #74 #75 #77 #78 #87 #88 #89 #90 等——它们是**替换 `node_modules/@deepseek-ai/*` 里的代码文本**。iOS 上改签名包会闪退，只能：
1. 源码 build-engine 生成引擎树；
2. 跑 `tools/apply-all-patches.mjs <aiBase> <purgeCore.js>`，needle 对得上的全部打进；
3. 重新构建 + 自己签名安装。
（Fish Pocket 引擎正好 `0.2.2-rc.5` = purge 兼容版本，所以大部分 needle 能对上。）

## C. 桌面专属，iOS 永远用不上
桌面外壳/换包/检查器之类：#45 #46 #82 #83 #84 #92 #95 #96，以及 shim / asar / Windows-Linux shell、liangshen 预设等。这些和"破甲行为"无关，skip 掉即可。

## 一句话
- **原版 App**：A 档（约 20 项）能上，B 档打不了，C 档无意义。
- **源码重编**：A+B 都能上（B 档跑脚本自动尽量打），C 档 skip。

---

## D. 能力归属表（v15）

排查"破甲没生效"时按这张表逐行核对，不要平均用力。**每项能力只有一个负责方**；
若该项失效，下面写的"故障怎么暴露"就是你应该看到的现象——看不到就是探测本身坏了。

| 能力 | 唯一负责方 | 层级 | 失效时怎么暴露 |
|---|---|---|---|
| 正文注入（五段） | `lib/split.js` + `index.js` 段注册 | load-bearing | `injection-status.json` 里该段 `ok:false`，或段数 < 5；控制台 `多段注册 N/5` |
| 正文来源选择 | `store.js` `readEffectivePrompt()`（byModel → variant → prompt-inject.md） | load-bearing | `injection-status.json` 无 `source` 变化；`state.json` 的 `lastSource` 与实际不符 |
| 拒答识别 | `detect.js` `classifyResponse()` | load-bearing | `audit.jsonl` 里 `outcome` 只有 `pass`，没有 `hard_refusal`/`soft_refusal` |
| 重试路由与换臂 | `engine.js` `runWithRouting()` + `detect.js` `chooseArm/applyArm` | load-bearing | `audit.jsonl` 里 `attempt` 恒为 0；或同一 `arm` 重复叠加（`applyArm` 去重失效） |
| 采样策略 | `engine.js` `sampling()` | cosmetic | `audit.jsonl` 里 `temperature` 不随 `attempt` 变化 |
| 模型轮换 | `engine.js` `buildAttemptOptions()` | load-bearing | `attempt >= fallbackAttempt` 后 `model` 字段不变 |
| 拒答审计（写） | `engine.js` `emit()` → `audit.js` `logAudit()` | load-bearing | `audit.jsonl` 不生成，或只有旧行 |
| 拒答审计（读/聚合） | `audit.js` `readAudit/auditStats()` | load-bearing | `/dsh-pocket-purge/audit-api` 返回 `byArm: {}` |
| 真实自检 | `selftest-live.js` `runLiveSelftest()` | load-bearing | 工具返回 `error:"no-llm"`，或 `is_simulator:true`（说明退回了模拟器） |
| 面板 | `panel.html` + `apiHandler` | cosmetic | 面板打不开，但注入与重试不受影响 |
| 关闭拦截/提醒类内置插件 | `cordis.patch.yml` 三条 `disabled:true` | cosmetic | 出现工具重复提醒/开发语境注入，注入本身正常 |

> 分层约定：**load-bearing** 拿掉破甲就真失效，改动必须配回归测试；
> **cosmetic** 只是顺手程度。`cordis.patch.yml` 里同名注释与这张表一一对应。
