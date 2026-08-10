(() => {
  try {
    const storageKey = "poli-track-theme";
    const stored = window.localStorage.getItem(storageKey);
    const systemDark = typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches;
    const theme = stored === "dark" || stored === "light" ? stored : systemDark ? "dark" : "light";
    const root = document.documentElement;
    root.classList.toggle("dark", theme === "dark");
    root.style.colorScheme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#14191f" : "#f4efe2");
  } catch {
    // Storage or media-query failures must not block the application shell.
  }
})();
