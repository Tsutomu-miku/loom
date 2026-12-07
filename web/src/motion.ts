export function playPageEntrance(element: HTMLElement) {
  const preference = matchMedia("(prefers-reduced-motion: reduce)");
  if (preference.matches) return;
  const style = getComputedStyle(element);
  const time = style.getPropertyValue("--dur-panel").trim();
  const duration = parseFloat(time) * (time.endsWith("ms") ? 1 : 1000);
  if (!(duration > 0)) return;
  const animation = element.animate(
    [
      { opacity: 0, transform: "translateY(10px)" },
      { opacity: 1, transform: "none" },
    ],
    {
      duration,
      easing: style.getPropertyValue("--ease-out").trim(),
    },
  );
  function cancel() {
    preference.removeEventListener("change", cancel);
    animation.cancel();
  }
  preference.addEventListener("change", cancel);
  void animation.finished.then(
    () => preference.removeEventListener("change", cancel),
    () => {},
  );
  return cancel;
}
