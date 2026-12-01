import { createRoot } from "react-dom/client";
import { createApi } from "./api";
import { readToken } from "./auth";
import { LocaleProvider } from "./locale";
import "./styles.css";
import TerminalView from "./terminal-view";

const root = document.getElementById("root");
if (!root) throw new Error("Missing terminal root");
const frame = createRoot(root);
let currentToken = "";
function open(token: string) {
  if (!token || token === currentToken) return;
  currentToken = token;
  frame.render(
    <LocaleProvider>
      <TerminalView api={createApi(token)} />
    </LocaleProvider>,
  );
}
addEventListener("message", ({ source, origin, data }) => {
  if (
    source === parent &&
    origin === location.origin &&
    data?.type === "loom:builtin-session" &&
    typeof data.token === "string"
  )
    open(data.token);
});
open(readToken());
