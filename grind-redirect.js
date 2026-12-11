/* Old bookmarks: /grind.html is a redirect to the research tree.
 *
 * The redirect lives in an external file so the page works with
 * `script-src 'self'` (no inline script, no CSP hash to maintain). The meta
 * refresh in grind.html already redirects without JavaScript; this is the
 * immediate fallback for browsers that honour it.
 */
location.replace("tree.html");
