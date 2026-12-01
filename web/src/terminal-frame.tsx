import { createRoot } from "react-dom/client";
import { createApi } from "./api";
import { LocaleProvider } from "./locale";
import type { Locale } from "./locale";
import "./styles.css";
import TerminalView from "./terminal-view";

const root = document.getElementById("root");
if (!root) throw new Error("Missing terminal root");
const frame = createRoot(root);
let session: { token: string; api: ReturnType<typeof createApi> } | undefined;
addEventListener("message", ({ source, origin, data }) => {
  if (
    source === parent &&
    origin === location.origin &&
    data?.type === "loom:builtin-session" &&
    typeof data.token === "string" &&
    data.token &&
    (data.theme === "light" || data.theme === "dark") &&
    (data.locale === "zh-CN" || data.locale === "en")
  ) {
    if (!session || session.token !== data.token)
      session = { token: data.token, api: createApi(data.token) };
    const locale: Locale = data.locale;
    document.documentElement.dataset.theme = data.theme;
    frame.render(
      <LocaleProvider locale={locale}>
        <TerminalView api={session.api} theme={data.theme} />
      </LocaleProvider>,
    );
  }
});
