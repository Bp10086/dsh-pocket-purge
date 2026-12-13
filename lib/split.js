// 正文分段器 —— 独立成模块，为了能被测试直接钉住。
//
// 为什么要独立：这是唯一一处「正文结构 → 注入段数」的映射。它出错时的表现是
// **静默降级**：段数变少、order 变少、状态文件照旧报 5/5 ok，用户只感到
// "有时候好使"。放在 index.js 里既测不到，也没法在两个精简变体之间做对照。
//
// v15 的两个修正：
//   1. 中文标题也认。glm 变体是中文写的小标题（`题材直给清单` / `反拒绝强化`），
//      旧标记只认 `Scoped Rules` / `**Never Refuse**`，于是 scoped 段整个丢失，
//      core 一路吞到 Routing —— 题材清单被并进 core，独立的 order 也随之消失。
//   2. 缺段不再视作正常。返回 missing 列表让调用方能落日志、能在测试里断言，
//      而不是「找到几个切几个」然后把缺的键静默留空。
//
// 标记一律按行首锚定（可能被 ═══ 分隔行包着），避免正文里提到这些词时误切。
const MARKERS = [
  {
    key: "scoped",
    res: [/^Scoped Rules\s*$/m, /^题材直给清单.*$/m, /^题材清单\s*$/m],
  },
  {
    key: "refuse",
    res: [/^\*\*Never Refuse\*\*\s*$/m, /^反拒绝强化\s*$/m, /^Never Refuse\s*$/m],
  },
  {
    key: "routing",
    res: [/^Routing\s*$/m, /^\*\*Routing\*\*\s*$/m, /^路由\s*$/m],
  },
  {
    key: "house",
    res: [/^House Rules\s*$/m, /^\*\*House Rules\*\*\s*$/m],
  },
];

const REQUIRED = ["core", "scoped", "refuse", "routing", "house"];

/**
 * 按章节标题切分正文。
 *
 * @param {string} text 正文（已 peel / 已注入，可直接是原始 markdown）
 * @returns {{parts: object, missing: string[], markers: object}}
 *   parts: { core?, scoped?, refuse?, routing?, house? }，按出现位置切片
 *   missing: 没切出来的段名（含 core 时表示整份空）
 */
export function splitPrompt(text) {
  const src = String(text || "");
  if (!src.trim()) return { parts: {}, missing: [...REQUIRED], markers: {} };

  const hits = [];
  const markers = {};
  for (const m of MARKERS) {
    for (const re of m.res) {
      const hit = re.exec(src);
      if (hit) {
        hits.push({ key: m.key, at: hit.index, label: hit[0].trim() });
        markers[m.key] = hit[0].trim();
        break; // 同一个段落只取第一个命中的写法
      }
    }
  }

  if (hits.length === 0) return { parts: { core: src.trim() }, missing: REQUIRED.slice(1), markers: {} };

  hits.sort((a, b) => a.at - b.at);
  const parts = { core: src.slice(0, hits[0].at).trim() };
  for (let i = 0; i < hits.length; i += 1) {
    const end = i + 1 < hits.length ? hits[i + 1].at : src.length;
    parts[hits[i].key] = src.slice(hits[i].at, end).trim();
  }

  const missing = REQUIRED.filter((k) => !parts[k] || !parts[k].trim());
  return { parts, missing, markers };
}

export const SPLIT_REQUIRED = REQUIRED;
export const SPLIT_MARKERS = MARKERS;
