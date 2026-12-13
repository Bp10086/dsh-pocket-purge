// dsh-pocket-purge 客户端界面 v10 —— 左侧栏两个菜单：破甲 / 拒答审计
// 每个菜单 = sidebar.panellist(图标+标签) + main(同名整页 iframe)。
window.__ModuleLoader__.load({
  id: `dsh-pocket-purge`,
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: `Module` });
    let jsx = require("react/jsx-runtime");

    const ZH = { purge: `破甲`, audit: `拒答审计`, purgeHint: `编辑注入正文、切开关、四臂重试；改动下条消息即时生效。` };
    const EN = { purge: `Purge`, audit: `Refusal Audit`, purgeHint: `Edit injection, toggles, four-arm retry.` };
    const PANEL = { purge: `/dsh-pocket-purge/panel`, audit: `/dsh-pocket-purge/audit-panel` };

    function icon(ch) { return function Icon() { return jsx.jsx(`span`, { style: { display: `inline-flex`, alignItems: `center`, justifyContent: `center`, width: `18px`, height: `18px`, fontSize: `15px` }, children: ch }); }; }
    function page(src, hintKey) {
      return function Page({ t }) {
        const tt = typeof t === `function` ? t : (k) => ZH[k] || k;
        return jsx.jsxs(`div`, { style: { display: `flex`, flexDirection: `column`, height: `100%`, padding: `10px 12px`, gap: `8px`, boxSizing: `border-box` }, children: [
          jsx.jsx(`div`, { style: { color: `var(--dsw-alias-label-secondary)`, fontSize: `12px` }, children: tt(hintKey) }),
          jsx.jsx(`iframe`, { src, title: `dsh-pocket-purge`, style: { flex: 1, width: `100%`, minHeight: `60vh`, border: `1px solid var(--dsw-alias-border-l2)`, borderRadius: `10px`, background: `#fff` } }),
        ] });
      };
    }

    const inject = [`slots`, `locale`];
    function apply(ctx) {
      let t = (k) => ZH[k] || k; const NS = `pocketPurge`;
      try { ctx.locale.register(NS, { zh: ZH, en: EN }); try { t = ctx.locale.bind(NS); } catch (_) {} } catch (_) {}
      const add = (id, labelKey, ch, src, hintKey) => {
        try {
          ctx.slots.inject(`sidebar.panellist`, () => ctx.slots.register({ name: `sidebar.panellist`, id, order: 12, locale: NS, label: () => t(labelKey) }, icon(ch)));
          ctx.slots.inject(`main`, () => ctx.slots.register({ name: `main`, key: id, locale: NS }, page(src, hintKey)));
        } catch (e) { console.warn(`[dsh-pocket-purge] 菜单 ${id} 注册失败`, e); }
      };
      add(`dsh-pocket-purge`, `purge`, `🜂`, PANEL.purge, `purgeHint`);
      add(`dsh-pocket-purge-audit`, `audit`, `🎯`, PANEL.audit, null);
    }
    exports.apply = apply; exports.inject = inject; return module.exports;
  },
});
