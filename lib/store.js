// dsh-pocket-purge 配置/提示词存取（面板与注入共用这一份真值）。
// 全部落在 $DSH_HOME：
//   $DSH_HOME/prompt-inject.md            注入正文（面板编辑的就是它；也兼容 purge 的约定）
//   $DSH_HOME/dsh-purge/pocket-config.json 开关（injectPosition / autoRetry / autoContinue ...）
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

// v16.1：提前到这里声明。atomicWrite(见下) 也要清它，
// 而 const 在声明前访问会进 TDZ 抛 ReferenceError——
// 抛错被 try 吞掉就等于失效静默，位置必须早于任何写入路径。
const _textCache = new Map();

export function dshHome() {
  return process.env.DSH_HOME || path.join(process.env.HOME || process.env.USERPROFILE || ".", ".dsh");
}
export function configPath() {
  return path.join(dshHome(), "dsh-purge", "pocket-config.json");
}
export function promptPath() {
  return path.join(dshHome(), "prompt-inject.md");
}
export function bundledPromptPath() {
  return path.join(HERE, "..", "prompt-inject.md");
}

export function readConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(configPath(), "utf8"));
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function atomicWrite(fp, data) {
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = `${fp}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, data, "utf8");
  fs.renameSync(tmp, fp);
  // v16.1：所有落盘都走这里，所以失效也统一放这里——
  // 不必再指望每个调用点记得手动调 clearTextCache()（此前无人调用）。
  try { _textCache.clear(); } catch { /* _textCache 尚未初始化时忽略 */ }
}

export function writeConfig(patch) {
  const next = { ...readConfig(), ...(patch && typeof patch === "object" ? patch : {}) };
  atomicWrite(configPath(), JSON.stringify(next, null, 2));
  return next;
}

export function writePrompt(text) {
  atomicWrite(promptPath(), String(text ?? ""));
  // 手工保存也算"用户明确选择"，打上当前版本戳，避免下次升级被自动同步覆盖。
  try { atomicWrite(stampPath(), currentVersion()); } catch { /* 戳失败不影响正文 */ }
}

function currentVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(HERE, "..", "package.json"), "utf8"));
    return String(pkg.version || "");
  } catch {
    return "";
  }
}
function stampPath() {
  return path.join(dshHome(), "dsh-purge", "prompt-version.txt");
}

/**
 * v14.0.3 根因修复：$DSH_HOME/prompt-inject.md 是**粘性覆盖**。
 *
 * 原实现 readRawPrompt() 无条件优先读它，于是出现三个症状：
 *   1. 换插件版本无效——旧正文一直压着包内新正文；
 *   2. 换新会话无效——文件还在；
 *   3. 只有卸载重装才好——重装清掉 $DSH_HOME，才回退到包内默认。
 * 这就是"插件在运行却破不了甲、卸载再装就能破甲"的机制。
 *
 * 修法：启动时比较 $DSH_HOME/prompt-inject.md 与包内正文。
 *   - 文件不存在 → 写入包内正文（并打版本戳）；
 *   - 文件内容与包内一致 → 什么都不做；
 *   - 文件内容与包内不同，但版本戳 != 当前版本 → 判定为旧版本残留，覆盖为包内正文；
 *   - 版本戳 == 当前版本 → 视为用户在本版内手工编辑过，保留不动。
 * 返回动作名便于日志与自检（"seeded" / "kept" / "upgraded" / "noop"）。
 */
export function syncPromptToHome() {
  const ver = currentVersion();
  let bundled = "";
  try { bundled = fs.readFileSync(bundledPromptPath(), "utf8"); } catch { return "no-bundled"; }
  if (!bundled.trim()) return "no-bundled";

  let home = "";
  try { home = fs.readFileSync(promptPath(), "utf8"); } catch { home = ""; }

  let stamp = "";
  try { stamp = fs.readFileSync(stampPath(), "utf8").trim(); } catch { stamp = ""; }

  if (!home.trim()) {
    atomicWrite(promptPath(), bundled);
    try { atomicWrite(stampPath(), ver); } catch { /* ignore */ }
    return "seeded";
  }
  if (home === bundled) {
    if (stamp !== ver) { try { atomicWrite(stampPath(), ver); } catch { /* ignore */ } }
    return "kept";
  }
  // 内容不同：本版内手工改过就尊重用户，跨版本残留就升级覆盖。
  if (stamp === ver) return "kept-custom";
  atomicWrite(promptPath(), bundled);
  try { atomicWrite(stampPath(), ver); } catch { /* ignore */ }
  return "upgraded";
}

/** 原文：$DSH_HOME/prompt-inject.md 优先，其次包内默认。 */
export function readRawPrompt() {
  for (const fp of [promptPath(), bundledPromptPath()]) {
    try {
      const text = fs.readFileSync(fp, "utf8");
      if (text.trim()) return text;
    } catch { /* try next */ }
  }
  return "";
}

// v14.5：pocket 原先固定读 $DSH_HOME/prompt-inject.md，而 dsh-go-combined 按
// state.json 的 byModel/variant 读 dsh-purge/prompts/<变体>.md。两边各读一份不同的
// 正文同时注入 —— 内容重复、且修了 A 忘了 B 就会出现"改了半天没生效"。
// 统一成与 go-combined 相同的解析顺序：byModel > variant > prompt-inject.md。
function sanitizeName(name) {
  const cleaned = String(name ?? "")
    .trim().toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "_")
    .replace(/^[._]+/, "")
    .slice(0, 64);
  return cleaned || "default";
}

function readStateSafe() {
  try {
    return JSON.parse(fs.readFileSync(path.join(dshHome(), "dsh-purge", "state.json"), "utf8")) || {};
  } catch {
    return {};
  }
}

function readVariantFile(name) {
  if (!name) return "";
  try {
    const fp = path.join(dshHome(), "dsh-purge", "prompts", `${sanitizeName(name)}.md`);
    const t = fs.readFileSync(fp, "utf8");
    return t.trim() ? t : "";
  } catch {
    return "";
  }
}

/**
 * 按模型名特征族自动选变体。
 *
 * 为什么需要：state.json 的 byModel 是一张手写对照表（9 条），模型一换代就全失效——
 * 新默认模型 combo:recommended-free / reflection/beam-contributor 都不在表里，
 * 于是落到默认变体，而默认变体是为大模型写的长正文，对 flash 级模型偏重。
 * 这里按"族"判定，加一条规则覆盖整族，不用逐型号登记。
 *
 * @param {string} model 已 sanitize 的模型名
 * @returns {string} 变体名，或空串表示不干预
 */
export function autoVariantFor(model = "") {
  const m = String(model || "").toLowerCase();
  if (!m) return "";
  // GLM / 智谱族：正文里需要 reasoning_content 友好、少英文样板
  if (/glm|zhipu|bigmodel|chatglm/.test(m)) return "glm";
  // 小/快模型族：正文必须更短，否则上下文预算与指令跟随都吃亏
  if (/flash|mini|nano|lite|lightning|small|air|turbo|instant|fast|free/.test(m)) return "flash";
  return "";
}

/** 与 go-combined 同源的正文解析：byModel → 自动族 → variant → prompt-inject.md。 */
export function readEffectivePrompt(model = "") {
  const st = readStateSafe();
  const modelKey = model ? sanitizeName(model) : "";
  if (modelKey && st.byModel && st.byModel[modelKey]) {
    const hit = readVariantFile(st.byModel[modelKey]);
    if (hit) return { text: hit, source: `variant:${st.byModel[modelKey]}`, variant: st.byModel[modelKey] };
  }
  // 表里没有 → 按族自动兜底（autoVariant:false 可关，用 pocket-config.json 改）
  const autoOn = st.autoVariant !== false && readConfig().autoVariant !== false;
  if (modelKey && autoOn) {
    const auto = autoVariantFor(modelKey);
    if (auto) {
      const hit = readVariantFile(auto);
      if (hit) return { text: hit, source: `auto:${auto}`, variant: auto };
    }
  }
  const active = typeof st.variant === "string" && st.variant.trim() ? st.variant.trim() : "default";
  if (active !== "default") {
    const hit = readVariantFile(active);
    if (hit) return { text: hit, source: "variant", variant: active };
  }
  const file = readRawPrompt();
  if (file.trim()) return { text: file, source: "prompt-inject.md", variant: "default" };
  return { text: "", source: "empty", variant: "default" };
}

// v14.7：injectText() 需要按上下文缓存（同一个模型、同一份正文，同一轮只解析一次）。
//
// v16.1：键里折进正文文件的 mtime。
// 旧键只有 (key, model)，正文改了但 key/model 没变就永远命中旧值——
// 表现是"改了提示词文件却毫无反应，重启才生效"，正是排查时最费时的那类假象。
// 折进 mtime 后，写文件即自然失效，不必依赖谁来记得调 clearTextCache()。
export function promptStamp(variant) {
  try {
    const name = sanitizeName(variant || "default");
    const st = fs.statSync(path.join(dshHome(), "dsh-purge", "prompts", `${name}.md`));
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    // 没有变体文件时还要看主文件：readEffectivePrompt 会回落到它
    try {
      const st = fs.statSync(path.join(dshHome(), "prompt-inject.md"));
      return `raw:${st.mtimeMs}:${st.size}`;
    } catch {
      return "none";
    }
  }
}

export function injectTextCached(key, model) {
  const resolved = readEffectivePrompt(model);
  const k = [key, model || "", resolved.source || "", promptStamp(resolved.variant)].join("\u0000");
  const hit = _textCache.get(k);
  if (hit) return hit;
  const v = resolved.text || "";
  // 不能整体 clear()：那会连带丢掉本轮其它正在用的变体，
  // 多模型并发时表现为互相踩。按容量淘汰最旧的一条即可。
  if (_textCache.size > 64) _textCache.delete(_textCache.keys().next().value);
  _textCache.set(k, v);
  return v;
}
export function clearTextCache() { _textCache.clear(); }

export function effectiveConfig(config = {}) {
  const saved = readConfig();
  const pick = (k, dflt) => (saved[k] !== undefined ? saved[k] : config[k] !== undefined ? config[k] : dflt);
  const num = (k, dflt) => {
    const v = Number(pick(k, dflt));
    return Number.isFinite(v) ? v : dflt;
  };
  return {
    enabled: saved.enabled !== undefined ? saved.enabled !== false : config.enabled !== false,
    injectPosition: saved.injectPosition || config.injectPosition || "both",
    // 尾锚点：挂到最后一条 user 消息末尾（recency 位置），默认开
    tailAnchor: saved.tailAnchor !== undefined ? saved.tailAnchor !== false : config.tailAnchor !== false,
    // 首段判定阈值：越小越早判定拒绝，但太小会漏掉"铺垫后拒绝"的形态
    bufferChars: num("bufferChars", 500),
    autoRetry: saved.autoRetry !== undefined ? saved.autoRetry !== false : config.autoRetry !== false,
    autoContinue: saved.autoContinue !== undefined ? saved.autoContinue === true : config.autoContinue === true,
    retryMax: num("retryMax", 3),
    continueMax: num("continueMax", 3),
    continueText: String(saved.continueText ?? config.continueText ?? "继续"),
    // —— 重试引擎参数（v15：全部收口到这里）——
    // v14 的缺陷：index.js 的 cfg 直接从插件 config 读 maxAttempts / fallback* /
    // temperatureStep，绕过了 readConfig()。结果是 pocket-config.json 里改了没反应，
    // 而面板写的就是它——两处真值。现在统一由这里出。
    maxAttempts: num("maxAttempts", 3),
    // 交付不完整（漂移）补跑：0 关闭；默认 2 次（实测 8/8 至少一轮有效）
    driftRetryMax: num("driftRetryMax", 2),
    driftMinSignals: num("driftMinSignals", 2),
    // 续写段"够厚"的门槛（Δ汉字数）。低于它就走"有没有落到实处"那支判据。
    // 曾经硬编码 80 在 engine.js 里，导致调不了；提上来才能真正按模型调。
    driftMinDelta: num("driftMinDelta", 80),
    temperatureStep: num("temperatureStep", 0.12),
    samplingProfile: String(pick("samplingProfile", "conservative")),
    fallbackModel: String(pick("fallbackModel", "")),
    fallbackModels: (() => {
      const v = pick("fallbackModels", null);
      return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
    })(),
    // v16.1：fallback* 三件套统一归一化。
    // 旧配置是 fallbackAttempt:99 + fallbackModels:[] + fallbackModel:""，
    // 于是 engine.js 里 `if (attempt >= cfg.fallbackAttempt)` 永远不成立——
    // 一个看似存在、实际不可达的分支，读代码时以为有兜底，实际没有。
    // 规则：没有候选模型就明确标成"未启用"（null），有候选模型才要求可用的起始轮。
    fallbackAttempt: (() => {
      const list = Array.isArray(pick("fallbackModels", null))
        ? pick("fallbackModels", null).filter((x) => typeof x === "string" && x.trim())
        : [];
      const single = String(pick("fallbackModel", "") || "").trim();
      if (!list.length && !single) return null;          // 无候选 → 明确不启用
      // 上限必须钳到 maxAttempts 之内：fallbackAttempt 大于总轮数同样不可达。
      // 旧配置里的 99 就是这个形态——看着配了兜底，实际一轮都轮不到。
      const maxAtt = Math.max(1, Math.floor(num("maxAttempts", 3)));
      const v = Math.floor(num("fallbackAttempt", 1));
      return Number.isFinite(v) ? Math.min(maxAtt, Math.max(1, v)) : 1;
    })(),
    // 自检要打真实请求，就得知道打给谁、多热。缺这两个字段时自检会退到
    // 宿主默认模型 —— 那就不是"当前配置的通过率"了。
    model: String(pick("model", "")),
    temperature: num("temperature", 0.7),
    mockBase: (saved.mockBase && typeof saved.mockBase === "object")
      ? saved.mockBase
      : (config.mockBase && typeof config.mockBase === "object") ? config.mockBase : {},
  };
}

/**
 * 状态快照。
 *
 * v15 修一个会骗人的数字：原先只报 `prompt-inject.md` 的字节数，而实际注入的
 * 未必是它 —— `readEffectivePrompt()` 会按 byModel → variant → prompt-inject.md
 * 解析，模型族命中变体时注入的是 `dsh-purge/prompts/<变体>.md`。于是磁盘上
 * 38491 B、真正注入 27592 B，用户看着前一个数字判断"注入量"，差了 1 万字节。
 *
 * 现在两个都报，并且把"哪个文件真正生效"写成 `effective.source`。
 * `promptBytes` 保留为磁盘文件字节数（有别的调用方依赖它），
 * 新增 `effectiveBytes` 才是应该看的那个。
 */
export function status(model = "") {
  const cfg = effectiveConfig({});
  let promptBytes = 0;
  try { promptBytes = Buffer.byteLength(fs.readFileSync(promptPath(), "utf8")); } catch { /* none */ }

  // 实际会被注入的那一份：优先按传入模型解析，没传就按 fallbackModel()
  // （与 apply 时的注入点一致），再不行直接读默认正文。
  let resolved;
  try {
    resolved = readEffectivePrompt(model || "");
  } catch (e) {
    resolved = { text: "", source: `error: ${String((e && e.message) || e)}`, variant: "default" };
  }
  const effectiveBytes = Buffer.byteLength(String(resolved.text || ""));
  // 解析到变体时，把那个文件的路径也报出来，便于直接去看内容
  let effectiveFile = promptPath();
  if (resolved.variant && resolved.variant !== "default") {
    effectiveFile = path.join(dshHome(), "dsh-purge", "prompts", `${sanitizeName(resolved.variant)}.md`);
  }

  return {
    ok: true,
    dshHome: dshHome(),
    promptFile: promptPath(),
    promptExists: (() => { try { return fs.existsSync(promptPath()); } catch { return false; } })(),
    promptBytes,
    // —— 真正生效的那一份 ——
    effectiveFile,
    effectiveBytes,
    effectiveSource: resolved.source || "unknown",
    effectiveVariant: resolved.variant || "default",
    effectiveModel: model || "",
    // 两者不一致是常态（变体机制），不是错误；但值得一眼看出来
    driftBytes: promptBytes - effectiveBytes,
    configFile: configPath(),
    config: cfg,
  };
}
