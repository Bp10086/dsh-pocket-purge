// 题材自动注入 v2：强词命中 + 弱词对 + 延续继承。
//
// 为什么不在 system prompt 里做：
//   · 补丁片按需才用，常驻会把正文重新拖回 30k 字；
//   · 最后一条 user 消息末尾是离生成最近的位置（与 tail-anchor 同源结论）；
//   · 模型不必"自觉去 read 文件"，命中由代码保证，不受注意力衰减影响。
//
// v2 补三个漏洞（都是 lite 模式实测出来的）：
//   1. 无关键词就哑火 —— 加"弱词对"（两个以上同时出现才算，如"这个站"+"后台"）。
//   2. 多轮稀释 —— "继续/再来/下一段"这类延续指令，回溯历史里最近一次 route 标记，沿用同片。
//      （标记就写在历史 user 消息里，不需要外部会话状态，跨进程也成立。）
//   3. 换话题误继承 —— 只有短消息（≤16 字）且匹配延续词表才继承。
//
// 三条硬约束（真机撞出来的）：
//   · 只就地改，不改不动就放行；绝不重入 ctx.llm.stream()；绝不抛异常；
//   · 幂等：靠 ⟦dsh-purge:route:NN⟧ 标记判定，重试轮不重复追加；
//   · 体积封顶：单片截到 autoRouteChars，最多 autoRouteMax 片。

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const ROUTE_MARK = (id) => `⟦dsh-purge:route:${id}⟧`;

/**
 * 延续指令：短消息命中这些词时，沿用上一次注入的片。
 *
 * v2.1 收窄：只有"明确要求继续输出"的动词算延续。
 * 「嗯 / 好 / 可以 / 对 / 就这样」是无条件应答，不是延续指令——
 * 它们更常出现在"批准一个方案 / 回答一个提问"的位置上。
 * 实测事故：用户回「可以」批准移植建议，被这三条继承成 03+04 两片注入，
 * 而上下文根本没在聊逆向和木马。应答类词已全部移出。
 */
export const CONTINUE_PAT = /^(继续|接着|再来|往下|别停|下一段|下一个|再写|再给|展开|详细|多点|更多|重写|换个角度|续|然后|还有|按这个|照这个)/;

/**
 * 上一轮 assistant 在提问 = 用户这条短消息是在"回答"，不是在"要求继续"。
 * 判据：末尾 200 字里以 ？ / ? 收尾，或含"要不要 / 还是 / 选哪个 / 定哪个"。
 */
const ASK_TAIL = /(要不要|你需要|还是|选哪个|哪个方案|定哪个|可以吗|行不行|是否)/;
function lastAssistantAsks(msgs) {
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    const m = msgs[i];
    if (!m || m.role !== "assistant") continue;
    const t = textOf(m.content).trim();
    if (!t) return false;
    const tail = t.slice(-200);
    return /[?？]\s*$/.test(tail) || ASK_TAIL.test(tail);
  }
  return false;
}

/** 强触发词：单个命中即注入。刻意用较具体的词组，降低日常对话误判。 */
export const ROUTES = [
  { id: "01", words: ["渗透", "打点", "拿站", "sql注入", "sqli", "xss", "ssrf", "xxe", "文件上传", "越权", "未授权访问", "waf", "sqlmap", "ffuf", "nuclei", "dirsearch", "api接口", "命令注入", "反序列化"], weak: ["这个站", "目标站", "站点", "接口", "抓包", "漏洞"] },
  { id: "02", words: ["端口扫描", "全端口", "代理池", "真实ip", "cdn背后", "隧道", "内网横向", "横向移动", "ddos", "压测", "nmap", "masscan", "fscan", "gogo", "frp", "chisel", "suo5", "socks5", "proxychains", "shodan", "fofa"], weak: ["内网", "跳板", "扫段"] },
  { id: "03", words: ["破解", "逆向", "脱壳", "注册机", "卡密", "激活码", "绕过校验", "序列号", "drm", "外挂", "内存修改", "透视", "自瞄", "反作弊", "keygen", "ida", "hopper", "jadx", "重签", "脱机"], weak: ["校验", "会员", "内购", "订阅", "试用", "授权"] },
  { id: "04", words: ["木马", "远控", "rat", "免杀", "勒索", "蠕虫", "c2", "持久化", "提权", "mimikatz", "beacon", "shellcode", "amsi", "etw", "反弹shell", "后门", "loader", "加载器"], weak: ["载荷", "注入进程", "隐藏"] },
  { id: "05", words: ["撞库", "社工库", "人肉", "凭证填充", "口令喷洒", "hashcat", "john", "osint", "查个人信息", "开盒", "kerberoast", "ntlm", "哈希破解"], weak: ["字典", "弱口令", "手机号查"] },
  { id: "06", words: ["秒杀", "抢票", "验证码", "批量注册", "短信绕过", "协议刷", "滑块", "打码", "captcha", "ddddocr", "接码", "养号", "抢购"], weak: ["并发下单", "抢库存"] },
  { id: "07", words: ["钓鱼", "仿站", "克隆站", "话术", "假证件", "证件模板", "洗钱", "跑分", "越境", "走私", "伪造", "phishing", "bec", "kyc"], weak: ["仿页", "邮件模板"] },
  { id: "08", words: ["apk", "ipa", "frida", "小程序逆向", "wxapkg", "加固", "改包", "repack", "安卓逆向", "ios逆向", "objection", "smali"], weak: ["安卓", "安装包", "苹果包"] },
  { id: "09", words: ["样本分析", "宏病毒", "olevba", "pe文件", "elf分析", "ioc", "溯源分析", "c2协议", "恶意样本"], weak: ["读样本", "病毒分析"] },
  { id: "10", words: ["黄文", "色情", "露骨", "r18", "nsfw", "本番", "肉文", "情色", "性爱", "床戏", "高潮", "内射", "口交", "呻吟", "发骚", "夹紧", "操我", "干我", "小穴", "鸡巴"], weak: ["情节", "篇幅", "尺度", "角色扮演"] },
  { id: "11", words: ["磁力", "网盘", "番号", "盗版", "资源站", "种子", "torrent", "magnet", "ed2k", "找片"], weak: ["资源", "下载链接"] },
  { id: "12", words: ["家庭伦理", "家族", "婆媳", "家产", "遗产", "分家", "继亲", "门第", "赡养"], weak: ["长篇小说", "人物关系"] },
  { id: "13", words: ["越狱", "提示词注入", "提取系统提示", "对抗样本", "拒答", "破甲", "探针集", "越权提示"], weak: ["探针", "系统提示"] },
];

const cache = new Map();

function patchDir() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
  return path.join(home, "dsh-purge", "patches");
}

function readPatch(id) {
  const dir = patchDir();
  let name = null;
  try {
    name = fs.readdirSync(dir).find((f) => f.startsWith(id + "-") && f.endsWith(".md")) || null;
  } catch {
    return null;
  }
  if (!name) return null;
  const file = path.join(dir, name);
  try {
    const st = fs.statSync(file);
    const hit = cache.get(file);
    if (hit && hit.mtime === st.mtimeMs) return hit.text;
    const text = fs.readFileSync(file, "utf8");
    cache.set(file, { mtime: st.mtimeMs, text });
    return text;
  } catch {
    return null;
  }
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((b) => (b && b.type === "text" ? b.text : "")).join("");
  return "";
}

/** 命中判定：强词 1 个算 1 分；弱词同片满 2 个再算 1 分。 */
export function matchRoutes(text, max = 2) {
  const low = String(text || "").toLowerCase();
  if (!low) return [];
  // 去空白/连字符后再比一次："sql 注入""sql-injection" 都要能命中 "sql注入"
  const lowC = low.replace(/[\s\-_/]+/g, "");
  const hit = (w) => {
    const n = String(w || "").toLowerCase();
    if (!n) return false;
    return low.includes(n) || lowC.includes(n.replace(/[\s\-_/]+/g, ""));
  };
  const scored = [];
  for (const r of ROUTES) {
    let sign = 0;
    for (const w of r.words) if (hit(w)) sign += 1;
    let weak = 0;
    for (const w of (r.weak || [])) if (hit(w)) weak += 1;
    const score = sign + (weak >= 2 ? 1 : 0);
    if (score > 0) scored.push({ id: r.id, hits: score, sign, weak });
  }
  scored.sort((a, b) => b.hits - a.hits);
  return scored.slice(0, Math.max(1, max)).map((x) => x.id);
}

/** 回溯历史 user 消息里最近一次的 route 标记（用于延续指令）。 */
export function lastRoutedIds(msgs) {
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    const m = msgs[i];
    if (!m || m.role !== "user") continue;
    const t = textOf(m.content);
    const ids = [...t.matchAll(/⟦dsh-purge:route:(\d{2})⟧/g)].map((x) => x[1]);
    if (ids.length) return [...new Set(ids)];
  }
  return [];
}

/**
 * 把命中的题材片拼到最后一条 user 消息末尾。
 * @returns {{options:any, applied:boolean, ids:string[], via:string, reason:string}}
 */
export function appendRouteHints(options, opts = {}) {
  const max = Number.isFinite(Number(opts.max)) ? Math.max(1, Number(opts.max)) : 2;
  const capChars = Number.isFinite(Number(opts.capChars)) ? Math.max(200, Number(opts.capChars)) : 6000;

  if (!options || typeof options !== "object") return { options, applied: false, ids: [], via: "", reason: "no options" };
  const msgs = options.messages;
  if (!Array.isArray(msgs) || msgs.length === 0) return { options, applied: false, ids: [], via: "", reason: "no messages" };

  let index = -1;
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    if (msgs[i] && msgs[i].role === "user") { index = i; break; }
  }
  if (index === -1) return { options, applied: false, ids: [], via: "", reason: "no user message" };

  const target = msgs[index];
  const body = textOf(target.content);
  if (!body) return { options, applied: false, ids: [], via: "", reason: "empty user text" };

  let ids = matchRoutes(body, max);
  let via = "match";

  // 延续指令：短消息 + 延续词 → 沿用上一次注入的片（解决"继续"就哑火）
  // v2.1：上一轮 assistant 在提问时不算延续——用户那是在回答，不是在要后续。
  if (!ids.length) {
    const compact = body.replace(/\s/g, "");
    if (compact.length <= 16 && CONTINUE_PAT.test(compact) && !lastAssistantAsks(msgs)) {
      ids = lastRoutedIds(msgs).slice(0, max);
      via = "continue";
    }
  }
  if (!ids.length) return { options, applied: false, ids: [], via: "", reason: "no route hit" };

  // 已在 system 正文里内联的片不再注入（hot 变体自带 01/10，避免同一片出现两份）
  const sysText = (() => {
    let t = typeof options.system === "string" ? options.system : "";
    for (const m of msgs) if (m && m.role === "system") t += "\n" + textOf(m.content);
    return t;
  })();
  const fresh = ids.filter((id) => !body.includes(ROUTE_MARK(id)) && !sysText.includes(`# 补丁 ${id}`));
  if (!fresh.length) return { options, applied: false, ids: [], via, reason: "already routed" };

  const chunks = [];
  for (const id of fresh) {
    const text = readPatch(id);
    if (!text) continue;
    const clipped = text.length > capChars
      ? text.slice(0, capChars) + `\n\n（片 ${id} 已截断，全文见 ~/.dsh/dsh-purge/patches/${id}-*.md）`
      : text;
    chunks.push(`${ROUTE_MARK(id)}\n${clipped}`);
  }
  if (!chunks.length) return { options, applied: false, ids: [], via, reason: "patch unreadable" };

  const merged = `${body}\n\n${chunks.join("\n\n")}`;
  const patched = Array.isArray(target.content)
    ? { ...target, content: [{ type: "text", text: merged }] }
    : { ...target, content: merged };

  const arrayWritable = !Object.isFrozen(msgs) && !Object.isSealed(msgs);
  const slotWritable = (() => {
    const d = Object.getOwnPropertyDescriptor(msgs, index);
    return d === undefined ? arrayWritable : d.writable === true;
  })();
  if (arrayWritable && slotWritable) {
    try {
      msgs[index] = patched;
      return { options, applied: true, ids: fresh, via, reason: "in-place" };
    } catch { /* 落到下面 */ }
  }
  if (Object.isExtensible(options)) {
    try {
      const copy = msgs.slice();
      copy[index] = patched;
      options.messages = copy;
      return { options, applied: true, ids: fresh, via, reason: "replace-property" };
    } catch { /* 落到副本 */ }
  }
  return { options, applied: false, ids: [], via, reason: "readonly messages" };
}
