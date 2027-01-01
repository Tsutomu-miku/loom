import { Button, Input } from "./ui/controls";
import { useLocale } from "./locale";
import { ArrowRight } from "lucide-react";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { createApi, errorMessage } from "./api";
import type { Session } from "./api";
import { LoomBrand } from "./brand";

const key = "nas-hub:token";
export function readToken() {
  try {
    return sessionStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}
export function storeToken(token?: string) {
  try {
    if (!token || token !== readToken()) {
      for (const name of Object.keys(sessionStorage)) {
        if (name.startsWith("loom:shell:") || name.startsWith("loom:draft:"))
          sessionStorage.removeItem(name);
      }
    }
    if (token) sessionStorage.setItem(key, token);
    else sessionStorage.removeItem(key);
  } catch {
    // The console remains usable in browsers that disable storage.
  }
}
export function AuthGate({
  onSession,
}: {
  onSession: (session: Session) => void;
}) {
  const { t } = useLocale();
  const [token, setToken] = useState("");
  const [saved] = useState(readToken);
  const [loading, setLoading] = useState(!!saved);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!saved) return;
    const controller = new AbortController();
    void createApi(saved)
      .session(controller.signal)
      .then(onSession)
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        storeToken();
        setLoading(false);
        setError(errorMessage(error));
      });
    return () => controller.abort();
  }, [onSession, saved]);

  async function signIn(event: FormEvent) {
    event.preventDefault();
    const value = token.trim();
    if (!value || loading) return;
    setLoading(true);
    setError("");
    try {
      const session = await createApi(value).session();
      storeToken(value);
      onSession(session);
    } catch (error) {
      setError(errorMessage(error));
      setLoading(false);
    }
  }
  return (
    <main className="auth-screen">
      <form className="auth-card" onSubmit={(event) => void signIn(event)}>
        <div className="auth-logo">
          <LoomBrand />
        </div>
        <h1>{t("登录工作台")}</h1>
        <p className="secondary">{t("输入管理员 Token 打开控制台。")}</p>
        <label htmlFor="admin-token">{t("管理员 Token")}</label>
        <Input
          autoFocus
          required
          id="admin-token"
          type="password"
          value={token}
          autoComplete="current-password"
          onChange={(event) => setToken(event.target.value)}
        />
        {error && (
          <p className="field-error" role="alert">
            {t(error)}
          </p>
        )}
        <Button
          variant="custom"
          className="primary"
          type="submit"
          disabled={loading || !token.trim()}
        >
          {t(loading ? "正在验证…" : "登录")} <ArrowRight size={14} />
        </Button>
      </form>
    </main>
  );
}
