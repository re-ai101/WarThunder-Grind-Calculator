/* index.js — landing page: the researchable vehicle count (en-US numbers).
 *
 * The static page text is plain English HTML; this file only fills the count
 * over all research trees so the landing page never pins a formatted string. Every
 * calculation lives in the research tree (tree.html); this page links to it.
 */
(function () {
  "use strict";
  const I18N = window.WT_I18N;
  if (!I18N) return;

  const LIVE = window.WT_TREES || null;

  /* Every nation/type pair with data counts as one tree. */
  function treeCount() {
    let nations = 0;
    let trees = 0;
    if (!LIVE) return { nations, trees };
    for (const types of Object.values(LIVE)) {
      const own = Object.values(types || {}).filter((tree) => tree && Array.isArray(tree.segments));
      if (!own.length) continue;
      nations += 1;
      trees += own.length;
    }
    return { nations, trees };
  }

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

  function render() {
    const researchable = document.querySelector("[data-plan-count]");
    if (researchable) {
      researchable.textContent = I18N.t("index.tree.li1", { count: I18N.n(researchableCount()) });
    }
    const counts = treeCount();
    const trees = document.querySelector("[data-plan-trees]");
    if (trees) {
      trees.textContent = I18N.t("index.tree.trees", { count: I18N.n(counts.trees) });
    }
    const nations = document.querySelector("[data-plan-nations]");
    if (nations) {
      nations.textContent = I18N.t("index.tree.li6", { nations: I18N.n(counts.nations), trees: I18N.n(counts.trees) });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", render, { once: true });
  } else {
    render();
  }
})();
