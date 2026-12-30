try {
  const mode = localStorage.getItem("nas-hub:theme");
  document.documentElement.dataset.theme =
    mode === "dark" || mode === "light"
      ? mode
      : matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light";
} catch {
  /* keep document default */
}
