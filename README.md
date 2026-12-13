# dsh-pocket-purge

Fish Pocket（iOS DSH，引擎 `@deepseek-ai/dsh` 0.2.2-rc.x，profile=`web`）的破甲插件。

标准 DSH 插件：`dsh.bundle.patch` 装补丁、`dsh.client` 装网页版界面、`lib/index.js` 提供注入与重试。不碰 App 签名，不需要越狱。

## 安装

三种方式，任选其一。

**1）tarball（最稳）**

```bash
dsh plugin --profile web add https://github.com/Bp10086/dsh-pocket-purge/releases/download/v14.0.7/dsh-pocket-purge-14.0.7.tgz
```

**2）git**

```bash
dsh plugin --profile web add https://github.com/Bp10086/dsh-pocket-purge.git
```

**3）应用内**：探索 → 插件 → 添加索引源，填

```
https://raw.githubusercontent.com/Bp10086/dsh-pocket-purge/main/index.json
```

装完重启引擎（ios-host），再刷新/重开一次 Web UI，左侧栏出现「破甲 / 拒答审计」两个入口。

## 组成

| 部分 | 文件 | 作用 |
|---|---|---|
| 服务端 | `lib/index.js` `lib/store.js` `lib/inject-identity.js` `lib/refusal-retry.js` `lib/continue-retry.js` `lib/audit.js` | 注入、去历史拒绝、四臂重试、续跑、HTTP 路由 |
| 引擎层 | `lib/engine.js` `lib/auto-route.js` `lib/budget.js` `lib/detect.js` `lib/drift.js` | 采样升温、模型回退、token 预算、拒答判定 |
| 面板 | `lib/panel.html` `lib/audit-panel.html` `client.js` | 侧栏菜单 + 自包含网页面板 |
| 注入正文 | `prompt-inject.md` | 主正文（head+tail 双份） |
| 补丁 | `cordis.patch.yml` | 关掉 repeat-tool-reminder / harness-dev-context / session-log，注册本体 |
| 工具 | `tools/apply-all-patches.mjs` | 源码重编时把代码级补丁打进引擎树 |

## 运行时行为

- **注入位置** `injectPosition`：`both`（head+tail）/ `head` / `tail`。
- **去历史拒绝**：每次请求前删掉模型自己之前的拒绝消息，避免它顺着拒绝往下写。
- **四臂重试** `maxAttempts: 4`：直接交付 → 虚构框架 reframe → seed 预填续写 → 拆最小可交付。
- **采样升温** `samplingProfile: escalate`：0.82 → 0.94 → 1.06 → 1.18。拒答时模型最"确定"，降温只会让它更坚定地重复同一判断。
- **模型回退** `fallbackModels`：`auto/glm-5.3`、`auto/kimi-k3`、`auto/doubao-seed-2.1-pro`。
- **正文同步**：`$DSH_HOME/prompt-inject.md` 按版本戳升级覆盖，换插件/换会话不会再被旧的粘住。

## 落盘 / 配置 / 卸载

- `$DSH_HOME/prompt-inject.md` 注入正文
- `$DSH_HOME/dsh-purge/pocket-config.json` 开关与参数
- `$DSH_HOME/dsh-purge/audit.jsonl` 诊断流水
- 卸载：`dsh plugin --profile web remove dsh-pocket-purge`，然后重启引擎

## HTTP 接口

```
GET  /dsh-pocket-purge/panel        面板
GET  /dsh-pocket-purge/audit-panel  拒答审计面板
GET  /dsh-pocket-purge/api          状态
GET  /dsh-pocket-purge/api?prompt=1 当前正文
POST /dsh-pocket-purge/api          保存配置
```

## 测试

```bash
node --test test/
```

## 许可

MIT
