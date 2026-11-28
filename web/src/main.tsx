import { createRoot } from "react-dom/client";
import App from "./App";
import { LocaleProvider } from "./locale";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing nas-hub root");
createRoot(root).render(
  <LocaleProvider>
    <App />
  </LocaleProvider>,
);
