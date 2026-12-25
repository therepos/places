/* Sets light or dark before the page draws, so there is no flash. Loaded as a plain
   blocking file because the content security policy forbids inline scripts. */
(function () {
  var KEY = "places:theme";
  var mq = window.matchMedia("(prefers-color-scheme: dark)");
  function apply() {
    var choice = null;
    try { choice = localStorage.getItem(KEY); } catch (e) { /* storage blocked: follow the device */ }
    var dark = choice === "dark" || (choice !== "light" && mq.matches);
    document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", dark ? "#0b0b0c" : "#ffffff");
  }
  apply();
  if (mq.addEventListener) mq.addEventListener("change", apply); else mq.addListener(apply);
  window.addEventListener("storage", function (e) { if (e.key === KEY) apply(); });
  window.applyPlacesTheme = function (choice) {
    try {
      if (choice === "light" || choice === "dark") localStorage.setItem(KEY, choice); else localStorage.removeItem(KEY);
    } catch (e) { /* ignore */ }
    apply();
  };
})();
