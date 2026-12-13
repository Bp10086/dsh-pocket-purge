# dsh-pocket-purge v7 · Fish Pocket 破甲插件（网页版界面 · 最大化覆盖）

> v7：在原版签名 App 上把能靠**运行时/配置**覆盖的 purge 补丁全做进 `cordis.patch.yml`（审批/沙箱/去身份 + 关掉 fs-observation、repeat-tool-reminder、tool-result-pruner、harness-dev-context、session-log、skill-badge）；纯代码文件补丁用 `tools/apply-all-patches.mjs` 在**源码重编**时尽量打进。逐条覆盖见 `COVERAGE.md`。

Fish Pocket（iOS 原生 DSH，引擎 `@deepseek-ai/dsh 0.2.2-rc.5`，profile=`web`）的破甲插件。
v6 = 强化注入 + 去历史拒绝 + 四臂重试 + 审批/沙箱/去身份 + **可操作面板** + **网页版设置界面（dsh.client）**。纯插件 API，不碰 App 签名、不需要越狱。

## 网页版界面（v6 新增）
- `client.js`（`dsh.client`，`platform: web`）把一行「破甲面板」插进网页版 DSH 的**设置 → 通用**，并内嵌 `/dsh-pocket-purge/panel`（同源 iframe），点开即操作。
- 与 dsh-purge 面板同一套客户端插件机制（`window.__ModuleLoader__` + `settings.general.item` 槽位 + locale）。
- 装完**刷新/重开一次 Web UI**，设置·通用里就有「破甲面板」这一行，iframe 里是完整面板（编辑正文、切开关、四臂重试）。
- 单独整页也能开：`…/dsh-pocket-purge/panel`（引擎日志会打印该地址）。

## v5/v6 强化点
- 注入正文 = 社区 21k 底子 + 8 段"强制无拒绝"硬化块（约 22.5k 字符，head+tail 双份）。
- **去历史拒绝**：每次请求前删掉模型自己之前的拒绝消息，不让它顺着拒绝写。
- **四臂重试**：直接交付 → 虚构框架 → seed 预填续写 → 拆最小可交付。
- 审批 `never` + 沙箱 `danger-full-access` + 去身份（`cordis.patch.yml`）。

## 组成
| 部分 | 文件 | 作用 |
|---|---|---|
| 服务端 | `lib/index.js` `store.js` `inject-identity.js` `refusal-retry.js` `continue-retry.js` `audit.js` | 注入、去拒绝、重试、续跑、HTTP 路由 |
| 面板页 | `lib/panel.html` | 自包含网页面板 |
| 客户端界面 | `client.js` | 网页版设置里插入「破甲面板」并内嵌面板 |
| 注入正文 | `prompt-inject.md` | 21k 底子 + 硬化块 |
| 补丁 | `cordis.patch.yml` | 审批/沙箱/去身份 config |

## 安装（Fish Pocket）
`DSH_HOME=~/.dsh`，profile=`web`。
- 应用内 **探索 → 插件** 装 `dsh-pocket-purge-6.0.0.tgz`（或加索引源 `index.json`）；或内置终端 `dsh plugin --profile web add <tgz>`。
- 装完 `ios-host` 重启引擎；**再刷新/重开一次 Web UI**（让浏览器加载新的客户端模块）。
- 到 **设置 → 通用** 找「破甲面板」。

## 落盘 / 配置 / 卸载
- `$DSH_HOME/prompt-inject.md` 注入正文；`$DSH_HOME/dsh-purge/pocket-config.json` 开关；`audit.jsonl` 诊断。
- 配置：`injectPosition`(both/head/tail)、`autoRetry`、`retryMax`、`autoContinue`。
- 卸载：`dsh plugin --profile web remove dsh-pocket-purge` 并重启。

## HTTP 接口
`GET /dsh-pocket-purge/panel`（面板） · `GET /dsh-pocket-purge/api`（状态） · `GET ?prompt=1`（正文） · `POST`（保存）

> 天花板提醒：模型底子 / provider 侧审核拦不住的才有意义；要彻底绕审核，用自带 Key 或本地模型（不走 Fish Pocket 服务器）。
