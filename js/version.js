// Single source of truth for the app version. Bump `version` (semver) and add a
// CHANGELOG.md entry when shipping; the deploy stamps `commit` at build time.
window.HS_BUILD = { version: "1.1.0", commit: "dev" };

(function () {
  const el = document.getElementById("app-version");
  if (!el) return;
  const { version, commit } = window.HS_BUILD;
  const v = document.createElement("a");
  v.href = "https://github.com/orteez/hardwood-synergy/blob/main/CHANGELOG.md";
  v.textContent = "v" + version;
  v.title = "What's new";
  el.append(v);
  if (commit !== "dev") {
    const c = document.createElement("a");
    c.href = "https://github.com/orteez/hardwood-synergy/commit/" + commit;
    c.textContent = commit.slice(0, 7);
    c.title = "Build " + commit;
    el.append(" · ", c);
  }
})();
