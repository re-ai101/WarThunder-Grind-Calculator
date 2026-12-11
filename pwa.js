/* PWA bootstrap for the static planner.
 *
 * The service worker is registered only on http(s): file:// keeps working
 * exactly as before and no registration error is logged there. The offline
 * banner is driven by navigator.onLine; the service worker itself only
 * supplies the cached shell and data. No page reload is forced when a new
 * worker takes over, so there is no reload loop.
 */
(function () {
  "use strict";

  const root = document.documentElement;

  function updateConnection() {
    root.setAttribute("data-connection", navigator.onLine === false ? "offline" : "online");
  }

  function fillOfflineText() {
    const target = document.getElementById("offlineHintText");
    if (!target || !window.WT_I18N) return;
    target.textContent = window.WT_I18N.t("pwa.offline");
  }

  /* The manifest link lives in an inert <template> in the page head. It is
     activated only on http(s), so a file:// page never starts a manifest
     request that the browser cannot serve. */
  function activateManifest() {
    if (document.querySelector('link[rel="manifest"]')) return;
    const template = document.getElementById("pwaManifest");
    if (template && template.content) {
      document.head.appendChild(template.content.cloneNode(true));
    }
  }

  updateConnection();
  fillOfflineText();
  window.addEventListener("online", updateConnection);
  window.addEventListener("offline", updateConnection);

  if (window.location.protocol !== "http:" && window.location.protocol !== "https:") return;
  activateManifest();
  if (!("serviceWorker" in navigator)) return;

  window.addEventListener("load", function () {
    navigator.serviceWorker.register("sw.js", { scope: "./" }).catch(function () {
      /* A failed registration (for example an insecure origin) must not
         break the planner; the page keeps working without the worker. */
    });
  });
})();
