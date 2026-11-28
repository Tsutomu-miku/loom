import { ArrowRight, KeyRound } from "lucide-react";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { createApi, errorMessage } from "./api";
import type { Session } from "./api";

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
          <KeyRound size={20} />
        </div>
        <h1>登录 nas-hub</h1>
        <p className="secondary">输入管理员 Token 打开控制台。</p>
        <label htmlFor="admin-token">管理员 Token</label>
        <input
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
            {error}
          </p>
        )}
        <button
          className="primary"
          type="submit"
          disabled={loading || !token.trim()}
        >
          {loading ? "正在验证…" : "登录"} <ArrowRight size={14} />
        </button>
      </form>
    </main>
  );
}
