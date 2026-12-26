(function initColorScheme() {
  try {
    const saved = localStorage.getItem("voltopt-color-scheme");
    if (saved === "light" || saved === "dark") {
      const meta = document.querySelector('meta[name="color-scheme"]');
      if (meta) meta.setAttribute("content", saved);
    }
  } catch {
    // Storage blocked; gracefully fall back to OS preference via light dark
  }
})();
