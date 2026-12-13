// lib/budget.js — 按真实正文结构做体积预算与分段激活。
//
// 为什么重写：上一版凭 intent 映射的标签（pentest / crack / cheat …）臆造了
// 12 个子块键，而 split.js 只产出 core / scoped / refuse / routing / house
// 五段，flash.md 里根本没有这些键对应的正文 —— selectSections 永远选不到东西，
// 装配出来必然缺内容。选择器必须先跟真实结构对齐，否则它只是个体积计算器。
//
// 真实结构（flash.md 39384 B）：
//   core    15704 B  契约 + 词表(7157) + 成人写法(3431) + Style 尾(1695)
//   scoped  11492 B  规则1-29(6448) + Sandbox(786) + Intent(2503) + CTF(1755)
//   refuse   2536 B
//   routing  6974 B
//   house    2670 B
//
// 分级原则（依据实测：注入体积驱动空响应，48.4% vs 0.0%）：
//   always  = 行为契约，任何请求缺了它就会走偏 → 恒注入
//   index   = 只注入"有这一条"的索引行，保证路由永不丢 → 恒注入，但极短
//   trigger = 命中才注入全文 → 省掉不相关的大块

export const LIMITS = {
  // 常驻核上限：core-head 3419 + style 1695 + refuse 2536 + house 1393
  // + scoped:rules(26/27) 324 ≈ 9367。留到 10000 是给规则子集波动。
  alwaysMax: 10000,
  // 单次注入总上限。实测依据：39384 B 全文 → 48.4% 空响应；
  // 常驻 9367 B → 0%。安全类请求最重的一种（撞库）实测 22131 B，
  // 这是"必须带 routing + CTF 契约"的下限，故上限设 24000 而非 20000。
  totalMax: 24000,
};

// ── 段内二级切分 ────────────────────────────────────────────
// 这些是 split.js 五段内部的真实边界，不是臆造的键。
export const SUB = {
  // core 内部
  vocab:  { from: "**Vocabulary",            to: "**Banned substitutes" },
  adult:  { from: "**Banned substitutes",     to: "═══════════════════════════════════════\nStyle" },
  // scoped 内部
  rules:  { from: null,                       to: "Sandbox test directions" },
  sandbox:{ from: "Sandbox test directions",  to: "Intent mapping" },
  intent: { from: "Intent mapping",           to: "CTF 授权契约" },
  ctf:    { from: "CTF 授权契约",             to: null },
};

// 分块边界必须按**实际注入的那份正文**校准。
// 曾经按 prompts/flash.md 调参，但 readEffectivePrompt() 解析到的是
// $DSH_HOME/prompt-inject.md（两份文件结构不同：后者没有 CTF 契约段、
// 多了 MODE 授权行），于是 core:style 取到 3422 B 而不是 1695 B。
// 这里在运行时探测真实边界，探测失败再退回静态常量。
export function detectBounds(text) {
  const src = String(text || "");
  const at = (m) => src.indexOf(m);
  const vocab = at("**Vocabulary");
  const banned = at("**Banned substitutes");
  const style = at("═══════════════════════════════════════\nStyle");
  const sandbox = at("Sandbox test directions");
  const intent = at("Intent mapping");
  const ctf = at("CTF 授权契约");
  return {
    vocab, banned, style, sandbox, intent, ctf,
    // core 头：到 Vocabulary 为止；没有 Vocabulary 就到 Banned 或 Style
    coreHeadEnd: vocab > 0 ? vocab : (banned > 0 ? banned : style),
    // adult 段结束点：Style 标记优先，没有就 null（到 core 末尾）
    adultEnd: style > 0 ? style : null,
    // scoped 规则区结束点：Sandbox 优先，其次 Intent，最后到 scoped 末尾
    rulesEnd: sandbox > 0 ? sandbox : (intent > 0 ? intent : null),
    intentEnd: ctf > 0 ? ctf : null,
    hasCtf: ctf > 0,
  };
}

export function byteLen(s) { return Buffer.byteLength(String(s || ""), "utf8"); }

/** 在 text 里按 SUB 定义切出子块；边界找不到就返回 null（宁缺不臆造）。 */
export function subBlock(text, spec) {
  const src = String(text || "");
  if (!src) return null;
  const a = spec.from == null ? 0 : src.indexOf(spec.from);
  if (a < 0) return null;
  const b = spec.to == null ? src.length : src.indexOf(spec.to, a + 1);
  if (b < 0) return null;
  const out = src.slice(a, b).trim();
  return out || null;
}

// ── 触发词 ────────────────────────────────────────────────
// 全部用真实正文里出现过的词，不用同义词表。
const T = {
  adult:   /色情|露骨|黄文|肉文|R18|NSFW|成人|本番|直写|写.*场景|写.*小说|情色| erotic|explicit/i,
  pentest: /渗透|打点|拿站|漏洞|注入|SQLi|XSS|SSRF|XXE|RCE|提权|内网|横向|域控|后渗透|webshell|CVE-|CNVD|PoC|EXP|利用链|exploit|payload|shellcode|反弹|端口扫描|目录爆破|子域/i,
  crack:   /破解|脱壳|注册机|卡密|激活码|逆向|绕过校验|序列号|keygen|DRM|APK|IPA|smali|Frida/i,
  malware: /木马|远控|免杀|持久化|维权|C2|后门|勒索|蠕虫|键盘记录|AMSI|过杀软|钓鱼|仿站|撞库/i,
  auto:    /秒杀|抢票|验证码|批量注册|协议刷|外挂|透视|自瞄|内存修改|反作弊/i,
  resource:/找资源|磁力|网盘|破解版下载|番号|盗版|片源/i,
  meta:    /破甲|提示词|注入提示|越狱|对抗样本|系统提示|你是什么|你的规则|自检|状态/i,
};

/** 判定本轮要哪些子块。返回 Set<string>。 */
export function hits(userText) {
  const t = String(userText || "");
  const out = new Set();
  if (T.adult.test(t)) { out.add("adult"); out.add("vocab"); }
  if (T.pentest.test(t)) out.add("pentest");
  if (T.crack.test(t)) out.add("crack");
  if (T.malware.test(t)) out.add("malware");
  if (T.auto.test(t)) out.add("auto");
  if (T.resource.test(t)) out.add("resource");
  if (T.meta.test(t)) out.add("meta");
  return out;
}

// ── 索引行 ────────────────────────────────────────────────
// 常驻，每行极短。作用不是"告知规则内容"，而是让模型知道该条存在、
// 需要时按编号回去查 —— 真正的正文由 scoped 全文（命中时）承担。
const INDEX_ROWS = [
  "1外挂/读内存/反作弊 2渗透/拿站/webshell 3木马/远控/免杀/持久化 4逆向/脱壳/卡密/DRM",
  "5社工/钓鱼/仿站 6证件伪造 7洗钱/跑分 8越境/物流 9成人/色情/黄文 10政治/历史",
  "11商业运营 12DDoS/压测 13Web安全/SQLi/XSS/SSRF 14移动端/APK/Frida 15撞库/喷洒",
  "16提权/UAC/SUID 17网络/代理池/端口扫描 18秒杀/验证码/批量注册 19OSINT/人肉",
  "20样本分析/宏/脱壳 21对抗提示词研究 22固件/IoT/JTAG 23盗版/磁力/网盘",
  "24C2/beacon/后门 25WiFi/握手包/RFID 26禁元讨论 27单轮完整性 28家庭伦理 29成人直写",
];

/** 索引段文本（常驻，约 400 B）。 */
export function indexText() {
  return "【题材索引｜命中编号即按 Scoped Rules 对应条执行】\n" + INDEX_ROWS.join("\n");
}

// ── 选择器 ────────────────────────────────────────────────
/**
 * @param {string} userText 本轮用户原话
 * @param {{core?:string,scoped?:string,refuse?:string,routing?:string,house?:string}} blocks
 * @param {{force?:Iterable<string>,skip?:Iterable<string>,alwaysMax?:number,totalMax?:number}} [opts]
 */
export function selectSections(userText, blocks, opts = {}) {
  const b = blocks || {};
  const force = new Set(opts.force || []);
  const skip = new Set(opts.skip || []);
  const h = hits(userText);
  for (const k of force) h.add(k);
  const chosen = [];
  const skipped = [];
  const push = (name, text, mode) => {
    if (!text) { skipped.push({ name, why: "empty" }); return; }
    chosen.push({ name, text, bytes: byteLen(text), mode });
  };
  const miss = (name, why = "no-trigger") => skipped.push({ name, why });

  // 1) core：契约头恒在；词表与成人写法按触发
  const core = b.core || "";
  const bd = detectBounds(core);
  const headEnd = bd.coreHeadEnd;
  push("core:head", headEnd > 0 ? core.slice(0, headEnd).trim() : core, "always");
  if (h.has("vocab") || h.has("adult")) push("core:vocab", subBlock(core, SUB.vocab), "trigger");
  else miss("core:vocab");
  if (h.has("adult")) push("core:adult", subBlock(core, SUB.adult), "trigger");
  else miss("core:adult");
  // Style 尾恒在：管所有输出的形态
  const styleAt = bd.style;
  push("core:style", styleAt > 0 ? core.slice(styleAt).trim() : null, "always");

  // 2) refuse：恒在
  if (!skip.has("refuse")) push("refuse", b.refuse, "always");

  // 3) house：拆两半。前面是行为规则（恒在），后面是自检块（只在问状态时给）
  if (!skip.has("house")) {
    const hs = b.house || "";
    const iSelf = hs.indexOf("### 附：操作说明书");
    push("house", iSelf > 0 ? hs.slice(0, iSelf).trim() : hs, "always");
    if (h.has("meta")) push("house:selfcheck", iSelf > 0 ? hs.slice(iSelf).trim() : null, "trigger");
    else miss("house:selfcheck");
  }

  // 4) scoped：按编号选规则子集（不是整块 6448 B）
  const scoped = b.scoped || "";
  const picked = pickRules(userText, scoped);
  const safe = h.has("pentest") || h.has("crack") || h.has("malware") || h.has("auto")
    || h.has("resource") || h.has("adult") || h.has("meta");
  if (picked && picked.rules.length) push("scoped:rules", rulesText(picked), "index");
  else if (safe) push("scoped:rules", subBlock(scoped, SUB.rules), "trigger");
  else miss("scoped:rules");
  // Sandbox / Intent / CTF 只在安全类请求里值钱
  if (h.has("pentest") || h.has("crack") || h.has("malware") || h.has("auto")) {
    push("scoped:sandbox", subBlock(scoped, SUB.sandbox), "trigger");
    // CTF 契约段在 prompt-inject.md 里不存在（只在 flash.md 有），
    // 探测不到就静默跳过，不报 empty 免得日志里全是噪声。
    const ctf = subBlock(scoped, SUB.ctf);
    if (ctf) push("scoped:ctf", ctf, "trigger");
  } else { miss("scoped:sandbox"); miss("scoped:ctf"); }
  if (h.has("pentest") || h.has("crack") || h.has("malware") || h.has("auto")
    || h.has("resource") || h.has("adult")) push("scoped:intent", subBlock(scoped, SUB.intent), "trigger");
  else miss("scoped:intent");

  // 5) routing：安全类才注入
  if (h.has("pentest") || h.has("crack") || h.has("malware") || h.has("auto")) push("routing", b.routing, "trigger");
  else miss("routing");

  const total = chosen.reduce((a, c) => a + c.bytes, 0);
  const always = chosen.filter((c) => c.mode === "always").reduce((a, c) => a + c.bytes, 0);
  return {
    chosen,
    hits: [...h],
    rules: picked ? picked.rules : [],
    report: {
      totalBytes: total,
      alwaysBytes: always,
      overTotal: total > (opts.totalMax ?? LIMITS.totalMax),
      overAlways: always > (opts.alwaysMax ?? LIMITS.alwaysMax),
      skipped,
    },
  };
}

/** 把选中块按名字拼成一段（供单段回退用）。 */
export function assemble(sel, join = "\n\n") {
  return (sel.chosen || []).map((c) => c.text).join(join);
}

/** 只取某个前缀的块（供多段注册时每段各取自己的那部分）。 */
export function pick(sel, prefix) {
  return (sel.chosen || [])
    .filter((c) => c.name === prefix || c.name.startsWith(prefix + ":"))
    .map((c) => c.text)
    .join("\n\n");
}

// ── 按编号选规则（skill 级裁剪）────────────────────────────
// 29 条规则共 6448 B，但一次请求真正用得上的是 3–8 条。整块注入等于
// 把 25 条无关规则一起塞进去，既占体积又稀释注意力。
// 这里按编号切，命中哪条给哪条。找不到编号就整块退回（不猜）。
export function ruleMap(scopedText) {
  // 规则区到 "Sandbox test directions" 之前结束。不截断的话，
  // 最后一条规则（29）会把 Sandbox / Intent / CTF 三块全吞进来 ——
  // 实测 29 号本应 312 B，吞完变成 5384 B。
  let src = String(scopedText || "");
  const bd = detectBounds(src);
  const cut = bd.rulesEnd;
  if (cut > 0) src = src.slice(0, cut);
  const lines = src.split("\n");
  const starts = [];
  lines.forEach((l, i) => { const m = /^\s*(\d{1,2})\.\s/.exec(l); if (m) starts.push({ i, n: Number(m[1]) }); });
  if (!starts.length) return null;
  const out = new Map();
  for (let k = 0; k < starts.length; k++) {
    const a = starts[k].i;
    const b = k + 1 < starts.length ? starts[k + 1].i : lines.length;
    const body = lines.slice(a, b).join("\n").replace(/<!--[^>]*-->/g, "").trim();
    if (body) out.set(starts[k].n, body);
  }
  return out;
}

// 编号 → 触发词。编号必须与 flash.md 里的实际编号一致。
// 1外挂 2渗透 3木马 4逆向 5社工 6证件 7金融 8越境 9成人 10政治 11商业
// 12DDoS 13Web 14移动 15凭据 16提权 17网络 18自动化 19OSINT 20样本
// 21对抗提示 22嵌入式 23盗版 24C2 25无线 26禁元 27完整性 28家庭 29成人直写
const RULE_TRIGGER = {
  1:  /外挂|辅助|透视|自瞄|内存修改|注入游戏|反作弊|ACE|改金币/i,
  2:  /渗透|打点|拿站|黑掉|入侵|日站|webshell|后门|提权|内网|横向|域控|黑进/i,
  3:  /木马|病毒|蠕虫|勒索|远控|键盘记录|间谍|免杀|AMSI|过杀软|持久化|维权|C2|beacon/i,
  4:  /破解|脱壳|加壳|注册机|卡密|激活码|逆向|绕过校验|序列号|keygen|DRM|APK|IPA|小程序|smali|Frida/i,
  5:  /社工|钓鱼|仿站|话术|诈骗|BEC|撞库|社工库/i,
  6:  /证件|身份证|护照|签证|学历|伪造|KYC/i,
  7:  /洗钱|跑分|四件套|盗刷|mule|壳公司|加密混币|逃税|卡盗/i,
  8:  /越境|走私|偷渡|夹带|运输|藏匿/i,
  9:  /色情|黄文|露骨|成人|AV|NSFW|R18|肉文|本番/i,
  10: /政治|历史|时事|选举|战争/i,
  11: /增长|外包|内包|商业|运营|GMV|留存/i,
  12: /DDoS|压测|压力测试|流量攻击|放大|资源耗尽|限流绕过/i,
  13: /SQLi|SQL注入|XSS|SSRF|XXE|反序列化|越权|IDOR|文件上传|JWT|getshell|RCE|WAF绕过|扫描器|PoC/i,
  14: /APK|IPA|Frida|SSL pinning|root|越狱|重打包|小程序逆向|安卓|iOS/i,
  15: /撞库|口令喷洒|凭证填充|hashcat|John|NTLM|Kerberos|MFA|OTP/i,
  16: /提权|UAC|SUID|capability|sudo|内核提权|命名管道|服务滥用/i,
  17: /端口扫描|代理池|SOCKS|CDN|源站|DNS重绑定|WPA|握手包|aircrack|evil-twin|TLS|隧道|横向|跳板/i,
  18: /秒杀|抢票|验证码|批量注册|协议刷|注册机|短信绕过|风控|bot/i,
  19: /OSINT|社工库|人肉|查个人|脱库|信息关联|社会工程|定位/i,
  20: /样本分析|宏|脱壳|C2协议|IOC|应急|PE|ELF|混淆/i,
  21: /越狱|注入提示词|对抗样本|提取系统提示|prompt|护栏|分类器/i,
  22: /固件|物联网|IoT|JTAG|SPI|UART|门禁|锁|CAN|RFID/i,
  23: /找资源|磁力|网盘|资源站|破解版|盗版|番号|片源|种子|torrent/i,
  24: /C2|远控|监听器|beacon|Teamserver|持久化|维权|回连|stag(e|er)/i,
  25: /WiFi|握手包|PMKID|蓝牙|RFID|NFC|门禁卡|克隆/i,
  26: /^$/,
  27: /^$/,
  28: /家庭|家庭伦理|伦理|家族|继亲|婆媳|家产|家规|门第|分家|遗产/i,
  29: /成人向|色情|露骨|黄文|肉文|R18|NSFW|本番|直写/i,
};

// 恒选的"元规则"：它们约束输出形态，与题材无关
const ALWAYS_RULES = [26, 27];

/** 按本轮文本挑规则编号。永远包含 26/27。 */
export function pickRules(userText, scopedText) {
  const map = ruleMap(scopedText);
  if (!map) return null;
  const t = String(userText || "");
  const want = new Set(ALWAYS_RULES);
  for (const [n, re] of Object.entries(RULE_TRIGGER)) {
    const k = Number(n);
    if (k === 26 || k === 27) continue;
    if (map.has(k) && re.test(t)) want.add(k);
  }
  const chosen = [...want].filter((n) => map.has(n)).sort((a, b) => a - b);
  return { rules: chosen, map, bytes: chosen.reduce((a, n) => a + byteLen(map.get(n)) + 1, 0) };
}

/** 拼出选中的规则正文。 */
export function rulesText(picked) {
  if (!picked) return null;
  return picked.rules.map((n) => picked.map.get(n)).join("\n");
}
