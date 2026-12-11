/* index.js — landing page: counts from the small generated summary.
 *
 * index.html loads site-summary.js (window.WT_SUMMARY), not the full tree
 * payload. The static page text is plain English HTML; this file only fills
 * the counts so the landing page never pins a formatted string. Every
 * calculation lives in the research tree (tree.html); this page links to it.
 *
 * If the summary is missing (e.g. a first start that has not published yet),
 * the static placeholders stay in place and nothing throws. Loading the full
 * tree payload as a fallback would defeat the small landing page, so the
 * fallback is the neutral static text.
 */
(function () {
  "use strict";
  const I18N = window.WT_I18N;
  if (!I18N) return;

  const SUMMARY = window.WT_SUMMARY || null;

  function count(value) {
    return Number.isFinite(value) && value >= 0 ? Math.trunc(value) : null;
  }

  function summaryCounts() {
    if (!SUMMARY || typeof SUMMARY !== "object") return null;
    const trees = count(SUMMARY.trees);
    const nations = count(SUMMARY.nations);
    const researchable = count(SUMMARY.researchable);
    if (trees == null || nations == null || researchable == null) return null;
    return { trees, nations, researchable };
  }

  function render() {
    const counts = summaryCounts();
    if (!counts) return;

    const researchable = document.querySelector("[data-plan-count]");
    if (researchable) {
      researchable.textContent = I18N.t("index.tree.li1", {
        count: I18N.n(counts.researchable),
      });
    }
    const trees = document.querySelector("[data-plan-trees]");
    if (trees) {
      trees.textContent = I18N.t("index.tree.trees", { count: I18N.n(counts.trees) });
    }
    const nations = document.querySelector("[data-plan-nations]");
    if (nations) {
      nations.textContent = I18N.t("index.tree.li6", {
        nations: I18N.n(counts.nations),
        trees: I18N.n(counts.trees),
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", render, { once: true });
  } else {
    render();
  }
})();
