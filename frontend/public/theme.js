// Runs before the app loads so the first paint already has the right theme.
// Auto (the default) follows the device; Light and Dark are fixed choices.
(function () {
    var choice = localStorage.getItem("theme");
    var root = document.documentElement;
    var dark;
    if (choice === "light" || choice === "dark") {
        root.setAttribute("data-theme", choice);
        dark = choice === "dark";
    } else {
        root.removeAttribute("data-theme");
        dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    }
    root.setAttribute("data-bs-theme", dark ? "dark" : "light");
    var meta = document.getElementById("theme-color");
    if (meta) {
        meta.setAttribute("content", dark ? "#111214" : "#f3f5f7");
    }
})();
