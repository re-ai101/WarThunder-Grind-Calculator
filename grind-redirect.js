/* Old bookmarks: /grind.html is a redirect to the research tree.
 *
 * The redirect lives in an external file so the page works with
 * `script-src 'self'` (no inline script, no CSP hash to maintain). The meta
 * refresh in grind.html already redirects without JavaScript; this is the
 * immediate fallback for browsers that honour it. The hash is kept so old
 * share links (#s=…) still reach the tree payload.
 */
location.replace("tree.html" + location.hash);
