/* boot-i18n.js — language bootstrap for all pages.
 *
 * Loaded with a blocking <script> after i18n.js (and, on pages that need it,
 * after tree-core.js). It picks the language (URL ?lang/#lang, then the stored
 * choice, then English — English is primary and navigator.language never
 * switches to German) and applies every data-i18n annotation before the page
 * is parsed, so no German default text flashes in English.
 * The page script adds its own dynamic renderers with WT_I18N.onChange.
 */
(function (global) {
  "use strict";
  if (!global.WT_I18N || !global.document) return;
  const I18N = global.WT_I18N;
  I18N.init();
  I18N.apply();
  const KEY = "wt-i18n-applied-v1";
  const apply = () => global.document.body && I18N.apply();
  if (!global.document.body) {
    global.document.addEventListener("DOMContentLoaded", apply, { once: true });
  } else {
    apply();
  }
  global.document.addEventListener("DOMContentLoaded", () => {
    global.document.documentElement.setAttribute(KEY, "1");
  }, { once: true });
})(typeof window !== "undefined" ? window : globalThis);
