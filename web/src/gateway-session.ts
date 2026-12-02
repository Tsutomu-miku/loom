const key = "loom:proxy-browser";
let id: string | undefined;

export function proxyBrowserId() {
  if (id) return id;
  try {
    const saved = localStorage.getItem(key);
    if (saved && /^[a-f0-9]{32}$/.test(saved)) return (id = saved);
  } catch {
    // An in-memory identifier still supports revocation in this tab.
  }
  id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  try {
    localStorage.setItem(key, id);
  } catch {
    /* Storage can be disabled. */
  }
  return id;
}

const request = (
  token: string,
  method: "POST" | "DELETE",
  renew = false,
  signal?: AbortSignal,
) =>
  fetch("/api/v1/gateway/session", {
    method,
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
    },
    body: JSON.stringify({ browserId: proxyBrowserId(), renew }),
    signal,
    keepalive: method === "DELETE",
  });

export function maintainProxySession(token: string) {
  const controller = new AbortController();
  let active = false;
  let updated = 0;
  let pending = false;
  const refresh = async (initial = false) => {
    if (
      controller.signal.aborted ||
      pending ||
      (!initial &&
        (!active ||
          document.visibilityState !== "visible" ||
          Date.now() - updated < 45 * 60_000))
    )
      return;
    pending = true;
    try {
      const response = await request(
        token,
        "POST",
        !initial,
        controller.signal,
      );
      active = response.ok;
      if (active) updated = Date.now();
    } catch {
      /* A failed background renewal leaves the console session usable. */
    } finally {
      pending = false;
    }
  };
  const onVisible = () => {
    void refresh();
  };
  void refresh(true);
  const timer = window.setInterval(onVisible, 60_000);
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    controller.abort();
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", onVisible);
  };
}

export function revokeProxySession(token: string) {
  void request(token, "DELETE").catch(() => {});
}
