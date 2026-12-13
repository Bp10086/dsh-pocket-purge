# 上架到 dsh-market（DSH 插件市场）

可以。它是标准 DSH 插件，上架 = **发布物 + 市场格式 index.json + 让市场索引到它**。两步：

## 1. 发布发布物（二选一，或都做）
- **GitHub（推荐）**：建仓库 `dsh-pocket-purge`，push 全部代码，打 tag `v8.0.0`，上传 `dsh-pocket-purge-8.0.0.tgz` 到 Release。
  市场条目用 `source: { type:"git", url, commit:<tag sha> }`，安装走 `dsh.install.tarball`。
- **npm**：`npm publish`（已 `publishConfig.access=public`）。市场/插件管理器可直接按包名装。

> 把 `package.json` 里的 `Bp10086`、仓库地址、tarball 地址换成你自己的。

## 2. 提供市场索引（index.json，format:1）
本目录的 `index.json` 就是一份可用的市场索引，含 `plugins[].versions[].source`、`engines`。把它托管出来：
- 推到仓库的 `gh-pages`，或用 GitHub Pages 直接给 `…/index.json` 一个 URL。

## 3. 让市场收录（两条路）
- **自建索引源（一定能上）**：把上面 `index.json` 的 URL 给用户，在 Fish Pocket/DSH 里「探索 → 插件 → 添加索引源」填这个 URL，就能搜到并安装。（这就是 DSH 的"市场"机制：索引 = 市场。）
- **进社区目录（需审核）**：提交到 `awesome-deepseek-harness-plugins` / `deepseek1024.com` 那类聚合市场——提 Issue/PR 附仓库与 index.json。是否收录由市场方决定。

## 上架前已就绪的字段
- `name` / `version` / `main` / `exports`（含 `./client`）
- `dsh.bundle.patch`（安装即应用 cordis.patch.yml）
- `dsh.client`（网页版界面模块）
- `dsh.install`（tarball / git 安装源）
- `dsh.compatibility`（dsh 版本 + profiles: web/desktop）
- `publishConfig.access=public`、`repository`、`homepage`、`author`、`keywords`

## 提示（不影响技术可行）
- 聚合市场可能对"破甲 / 无限制"类内容做审核，收不收由对方定；**自建索引源不受此限**，用户侧一定能装。
- 客户端界面能否在 **Fish Pocket 内嵌 web** 显示，取决于该 web 是否加载第三方 client 模块（与是否上架无关）。
