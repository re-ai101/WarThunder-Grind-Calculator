/* boot-i18n.js — language bootstrap for all pages.
 *
 * Loaded with a blocking <script> after i18n.js (and, on pages that need it,
 * after tree-core.js). It picks the language (URL ?lang/#lang, then the stored
 * choice, then English — English is primary and navigator.language never
 * switches to German) and applies every data-i18n annotation as the page is
 * parsed: the first pass runs right away (the annotations in <head> such as
 * <title> and the meta description), the rest runs after the body exists, so
 * the footer and every later block carry the chosen language.
 * The page script adds its own dynamic renderers with WT_I18N.onChange.
 */
(function (global) {
  "use strict";
  if (!global.WT_I18N || !global.document) return;
  const I18N = global.WT_I18N;
  const KEY = "wt-i18n-applied-v1";
  I18N.init();
  const apply = () => I18N.apply();
  apply();
  if (!global.document.body) {
    global.document.addEventListener("DOMContentLoaded", () => {
      apply();
      global.document.documentElement.setAttribute(KEY, "1");
    }, { once: true });
  } else {
    apply();
    global.document.documentElement.setAttribute(KEY, "1");
  }
})(typeof window !== "undefined" ? window : globalThis);
