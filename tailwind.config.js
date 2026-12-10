/** Tailwind CSS build for the static planner.
 *
 * The generated stylesheet is checked in as assets/app.css so the pages keep
 * working from file:// without a build.  DaisyUI's normal dark theme is the
 * only theme; the pages opt in with data-theme="dark".
 */
module.exports = {
  content: [
    "./index.html",
    "./tree.html",
    "./tree.js",
    "./index.js",
  ],
  theme: {
    extend: {},
  },
  plugins: [require("daisyui")],
  daisyui: {
    themes: ["dark"],
    darkTheme: "dark",
    logs: false,
  },
};
