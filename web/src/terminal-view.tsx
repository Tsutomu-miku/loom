import { Button } from "./ui/controls";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import "./styles/interactive-terminal.css";
import { useEffect, useRef, useState } from "react";
import { errorMessage } from "./api";
import type { Api, TerminalTarget } from "./api";
import { useLocale } from "./locale";

const errors: Record<string, string> = {
  unavailable: "该设备的终端暂不可用。",
  busy: "已达到终端会话上限。",
  disconnected: "终端连接已断开。",
  overflow: "终端输出积压过多，会话已关闭。",
  idle: "终端因空闲已关闭。",
};

function terminalTheme(element: HTMLElement) {
  const styles = getComputedStyle(element);
  return {
    background: styles.getPropertyValue("--terminal-background").trim(),
    foreground: styles.getPropertyValue("--terminal-foreground").trim(),
    cursor: styles.getPropertyValue("--terminal-cursor").trim(),
    selectionBackground: styles.getPropertyValue("--terminal-selection").trim(),
  };
}

export default function TerminalView({
  api,
  theme,
}: {
  api: Api;
  theme: "light" | "dark";
}) {
  const { t } = useLocale();
  const [targets, setTargets] = useState<TerminalTarget[]>();
  const [target, setTarget] = useState("");
  const [selection, setSelection] = useState<{ id: string }>();
  const [revision, setRevision] = useState(0);
  const [active, setActive] = useState(false);
  const [status, setStatus] = useState<string | number>("未连接");
  const [error, setError] = useState("");
  const host = useRef<HTMLDivElement>(null);
  const xterm = useRef<Terminal>(undefined);
  const disconnect = useRef<() => void>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    void api.terminalTargets(controller.signal).then(
      (rows) => {
        setTargets(rows);
        setTarget((current) =>
          rows.some((row) => row.id === current && row.available)
            ? current
            : (rows.find((row) => row.available)?.id ?? ""),
        );
      },
      (failure: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(failure));
      },
    );
    return () => controller.abort();
  }, [api, revision]);

  useEffect(() => {
    const element = host.current;
    if (!element || !selection) return;
    const controller = new AbortController();
    const terminal = new Terminal({
      cursorBlink: true,
      scrollback: 2000,
      fontFamily: 'ui-monospace, "Cascadia Code", Consolas, monospace',
      theme: terminalTheme(element),
      disableStdin: true,
    });
    xterm.current = terminal;
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(element);
    const fitVisible = () => {
      if (element.clientWidth && element.clientHeight) fit.fit();
    };
    let socket: WebSocket | undefined;
    let ready = false;
    let ended = false;
    let frame = 0;
    const finish = (message: string | number, failure = "") => {
      ended = true;
      ready = false;
      terminal.options.disableStdin = true;
      controller.abort();
      socket?.close();
      setActive(false);
      setStatus(message);
      setError(failure);
    };
    disconnect.current = () => finish("已断开");
    const dimensions = () => ({
      cols: Math.max(2, Math.min(500, terminal.cols)),
      rows: Math.max(2, Math.min(300, terminal.rows)),
    });
    const send = (message: object) => {
      if (socket?.readyState !== WebSocket.OPEN) return;
      if (socket.bufferedAmount > 1024 * 1024)
        finish("已断开", "终端连接已断开。");
      else socket.send(JSON.stringify(message));
    };
    const resize = terminal.onResize(() => {
      if (ready) send({ type: "resize", ...dimensions() });
    });
    const input = terminal.onData((text) => {
      if (!ready) return;
      for (const data of text.match(/[\s\S]{1,4096}/gu) ?? [])
        send({ type: "input", data });
    });
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fitVisible);
    });
    observer.observe(element);
    fitVisible();
    void api.terminalTicket(selection.id, controller.signal).then(
      ({ ticket }) => {
        if (controller.signal.aborted) return;
        const url = new URL("/api/v1/terminal/connect", window.location.origin);
        url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
        socket = new WebSocket(url, ["loom-terminal", ticket]);
        socket.onopen = () => {
          fitVisible();
          send({ type: "start", ...dimensions() });
        };
        socket.onmessage = ({ data }) => {
          if (ended) return;
          const event = JSON.parse(data);
          if (event.type === "ready") {
            ready = true;
            terminal.options.disableStdin = false;
            setStatus("已连接");
            if (element.getClientRects().length) terminal.focus();
          } else if (event.type === "output") {
            terminal.write(event.data, () =>
              send({ type: "ack", size: event.data.length }),
            );
          } else if (event.type === "exit") {
            finish(event.code);
          } else if (event.type === "error") {
            finish("已断开", errors[event.code] ?? errors.disconnected);
          }
        };
        socket.onclose = () => {
          if (!ended) finish("已断开", "终端连接已断开。");
        };
      },
      (failure: unknown) => {
        if (!controller.signal.aborted) finish("已断开", errorMessage(failure));
      },
    );
    return () => {
      ended = true;
      disconnect.current = undefined;
      xterm.current = undefined;
      controller.abort();
      socket?.close();
      observer.disconnect();
      cancelAnimationFrame(frame);
      resize.dispose();
      input.dispose();
      terminal.dispose();
    };
  }, [api, selection]);
  useEffect(() => {
    if (xterm.current && host.current)
      xterm.current.options.theme = terminalTheme(host.current);
  }, [theme]);

  return (
    <section className="terminal-workspace" aria-label={t("终端")}>
      <div className="terminal-toolbar">
        <label htmlFor="terminal-device">{t("目标设备")}</label>
        <select
          id="terminal-device"
          value={target}
          disabled={active}
          onChange={(event) => setTarget(event.target.value)}
        >
          {!target && <option value="">{t("选择设备")}</option>}
          {targets?.map(({ id, name, status, available }) => (
            <option key={id} value={id} disabled={!available}>
              {name}
              {available
                ? ""
                : ` · ${t(status === "offline" ? "离线" : "终端未启用")}`}
            </option>
          ))}
        </select>
        {active ? (
          <Button
            variant="custom"
            className="button"
            type="button"
            onClick={() => disconnect.current?.()}
          >
            {t("断开终端")}
          </Button>
        ) : (
          <Button
            variant="custom"
            type="button"
            className="primary"
            disabled={!target}
            onClick={() => {
              setActive(true);
              setStatus("正在连接终端…");
              setError("");
              setSelection({ id: target });
            }}
          >
            {t("连接终端")}
          </Button>
        )}
        <Button
          variant="custom"
          type="button"
          className="button"
          disabled={active}
          onClick={() => setRevision(revision + 1)}
        >
          {t("刷新设备")}
        </Button>
        <span className="secondary" role="status">
          {typeof status === "number" ? `${t("退出码")} ${status}` : t(status)}
        </span>
      </div>
      {error && (
        <p className="field-error" role="alert">
          {t(error)}
        </p>
      )}
      {targets && !target && !active && (
        <p className="secondary">
          {t(
            "在目标设备的 Loom 进程配置中设置 LOOM_TERMINAL=1 并重启，再刷新设备。",
          )}
        </p>
      )}
      <div className="terminal-screen">
        <div ref={host} className="terminal-host" />
      </div>
    </section>
  );
}
