/* index.js — landing page: localized numbers (1.826 vs 1,826, RP/SL figures).
 *
 * Static text lives in i18n.js (data-i18n attributes); this file fills the
 * numbers with the active locale and recomputes the Sweden default JAS39E plan
 * with the tree solver so the landing page never pins formatted strings. Every
 * calculation now lives in the research tree (tree.html); this page only
 * links to it.
 */
(function () {
  "use strict";
  const I18N = window.WT_I18N;
  if (!I18N) return;

  const LIVE = window.WT_TREES || null;

  function researchableCount() {
    let researchable = 0;
    if (!LIVE) return researchable;
    for (const types of Object.values(LIVE)) {
      for (const tree of Object.values(types || {})) {
        if (!tree || !Array.isArray(tree.segments)) continue;
        for (const segment of tree.segments) {
          researchable += (segment.main || []).length + (segment.optional || []).length;
        }
      }
    }
    return researchable;
  }

  function swedenDefault() {
    const sweden = LIVE && LIVE.sweden && LIVE.sweden.aviation;
    if (!sweden || !window.WTTreeCore) return null;
    try {
      const core = window.WTTreeCore.create(sweden);
      const targetId = sweden.targetDefault || "saab_jas39e";
      const res = core.solveMany({}, [targetId], "rp");
      if (!res || res.error) return null;
      return {
        rp: res.total.rp,
        sl: res.total.sl,
        count: res.plan.length,
        gates: `${I18N.n(res.gatesMet)}/${I18N.n(res.gatesRequired)}`,
      };
    } catch (err) {
      return null;
    }
  }

  function render() {
    const researchable = document.querySelector('[data-i18n="index.tree.li1"]');
    if (researchable) {
      researchable.textContent = I18N.t("index.tree.li1", { count: I18N.n(researchableCount()) });
    }
    const plan = swedenDefault();
    const li1 = document.querySelector('[data-i18n-html="index.cost.li1"]');
    if (li1) {
      li1.innerHTML = I18N.t("index.cost.li1", {
        rp: I18N.n(plan ? plan.rp : 3641000),
        sl: I18N.n(plan ? plan.sl : 10836200),
      });
    }
    const li2 = document.querySelector('[data-i18n="index.cost.li2"]');
    if (li2) {
      li2.textContent = I18N.t("index.cost.li2", {
        count: I18N.n(plan ? plan.count : 39),
        gates: plan ? plan.gates : "8/8",
      });
    }
  }

  I18N.onChange(render);
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", render, { once: true });
  } else {
    render();
  }
})();
