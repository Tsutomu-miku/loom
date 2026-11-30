import { useState } from "react";
import type { FormEvent } from "react";
import type { Api, Device, ProvisionedDevice } from "./api";
import { errorMessage } from "./api";
import { DialogHeading, Modal } from "./dialogs";
import { useLocale } from "./locale";
import { Tag } from "./panels";

export function NodeSelect({
  nodes,
  value,
  onChange,
  all = false,
  target = false,
}: {
  nodes: Device[];
  value: string;
  onChange(value: string): void;
  all?: boolean;
  target?: boolean;
}) {
  const { t } = useLocale();
  return (
    <select
      className="lm-select node-select"
      aria-label={t(target ? "目标设备" : all ? "按设备筛选" : "切换设备")}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {all && <option value="">{t("全部设备")}</option>}
      {nodes.map((node) => (
        <option
          key={node.id}
          value={node.id}
          disabled={target && node.status === "offline"}
        >
          {node.kind === "local" ? t("本机") : node.name}
          {node.status === "offline" ? ` · ${t("离线")}` : ""}
        </option>
      ))}
    </select>
  );
}

type Change = { kind: "create" } | { kind: "rotate" | "remove"; node: Device };

export function Devices({
  api,
  nodes,
  refresh,
  view,
  capabilities,
}: {
  api: Api;
  nodes: Device[];
  refresh(): Promise<void>;
  view(id: string): void;
  capabilities(id: string): void;
}) {
  const { t, locale } = useLocale();
  const [change, setChange] = useState<Change>();
  const [receipt, setReceipt] = useState<ProvisionedDevice>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copy, setCopy] = useState("");
  const [visible, setVisible] = useState(false);
  const open = (next: Change) => {
    setError("");
    setChange(next);
  };
  const closeReceipt = () => {
    setReceipt(undefined);
    setVisible(false);
    setCopy("");
  };
  const close = () => {
    if (!busy) setChange(undefined);
  };
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!change || busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      if (change.kind === "remove") await api.removeNode(change.node.id);
      else
        setReceipt(
          change.kind === "rotate"
            ? await api.rotateNode(change.node.id)
            : await api.createNode({
                id: String(form.get("id")).trim(),
                name: String(form.get("name")).trim(),
                tags: String(form.get("tags"))
                  .split(/[,\s]+/)
                  .filter(Boolean),
              }),
        );
      setChange(undefined);
      await refresh();
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  async function copyValue(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopy(t("已复制"));
    } catch {
      setCopy(t("无法自动复制，请手动复制。"));
    }
  }
  const hub =
    location.protocol === "https:" ||
    ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)
      ? location.origin
      : "https://<Loom 域名>";
  const command = `loom node --hub '${hub}' --token-file ./loom-node.token`;
  const title = t(
    change?.kind === "rotate"
      ? "轮换令牌"
      : change?.kind === "remove"
        ? "删除设备"
        : "添加设备",
  );
  return (
    <section className="lm-page">
      <header className="lm-page-head">
        <div>
          <h1 className="lm-title">{t("设备管理")}</h1>
          <p className="lm-subtitle">{t("查看本机与已登记的远程设备。")}</p>
        </div>
        <button
          className="lm-btn lm-btn-primary"
          onClick={() => open({ kind: "create" })}
        >
          {t("+ 添加设备")}
        </button>
      </header>
      {error && !change && (
        <p className="lm-banner is-error" role="alert">
          {t(error)}
        </p>
      )}
      <div className="lm-table-wrap lm-card">
        <table className="lm-table">
          <thead>
            <tr>
              {[
                "设备",
                "状态",
                "系统",
                "延迟",
                "插件 / 动作",
                "最近在线",
                "操作",
              ].map((label) => (
                <th key={label} scope="col">
                  {t(label)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {nodes.map((node) => (
              <tr key={node.id}>
                <td>
                  <strong>
                    {node.kind === "local" ? t("本机") : node.name}
                  </strong>
                  <div className="mono muted">{node.id}</div>
                </td>
                <td>
                  <span className="device-status">
                    <span aria-hidden="true" className={`dot ${node.status}`} />
                    {t(node.status === "online" ? "在线" : "离线")}
                  </span>
                </td>
                <td>
                  {[node.os, node.arch].filter(Boolean).join(" / ") || "—"}
                  {node.hostname && (
                    <div className="muted">{node.hostname}</div>
                  )}
                </td>
                <td>
                  {node.latencyMs === null ? "—" : `${node.latencyMs} ms`}
                </td>
                <td>
                  {node.pluginCount} / {node.actionCount}
                </td>
                <td>
                  {node.lastSeenAt
                    ? new Date(node.lastSeenAt).toLocaleString(locale)
                    : "—"}
                </td>
                <td>
                  {node.kind === "remote" ? (
                    <div className="lm-actions">
                      <button
                        className="lm-btn lm-btn-sm"
                        onClick={() => view(node.id)}
                        disabled={node.status !== "online"}
                      >
                        {t("管理插件")}
                      </button>
                      <button
                        className="lm-btn lm-btn-sm"
                        onClick={() => capabilities(node.id)}
                        disabled={node.status !== "online"}
                      >
                        {t("查看能力")}
                      </button>
                      <button
                        className="lm-btn lm-btn-sm"
                        onClick={() => open({ kind: "rotate", node })}
                      >
                        {t("轮换令牌")}
                      </button>
                      <button
                        className="lm-btn lm-btn-sm"
                        onClick={() => open({ kind: "remove", node })}
                      >
                        {t("删除设备")}
                      </button>
                    </div>
                  ) : (
                    <Tag>{t("内置")}</Tag>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {change && (
        <Modal label={title} className="lm-dialog" onClose={close}>
          <DialogHeading title={title} close={close} disabled={busy} />
          <form onSubmit={(event) => void submit(event)}>
            <div className="lm-dialog-body">
              {error && (
                <p className="lm-banner is-error" role="alert">
                  {t(error)}
                </p>
              )}
              {change.kind === "create" ? (
                <>
                  <label className="lm-field">
                    <span className="lm-label">{t("设备 ID")}</span>
                    <input
                      autoFocus
                      className="lm-input"
                      name="id"
                      required
                      pattern="[a-z][a-z0-9\-]{1,48}"
                      maxLength={49}
                      placeholder="home-nas"
                    />
                  </label>
                  <label className="lm-field">
                    <span className="lm-label">{t("设备名称")}</span>
                    <input
                      className="lm-input"
                      name="name"
                      required
                      maxLength={100}
                    />
                  </label>
                  <label className="lm-field">
                    <span className="lm-label">{t("标签（逗号分隔）")}</span>
                    <input
                      className="lm-input"
                      name="tags"
                      placeholder="nas, home"
                    />
                  </label>
                  <p className="lm-subtitle">
                    {t("只登记你信任的设备及其插件。")}
                  </p>
                </>
              ) : (
                <p>
                  {change.node.name} ·{" "}
                  {t(
                    change.kind === "rotate"
                      ? "轮换后旧令牌失效，设备会断开。"
                      : "删除会立即断开设备并吊销令牌。",
                  )}
                </p>
              )}
            </div>
            <footer className="lm-dialog-foot">
              <button
                type="button"
                className="lm-btn"
                onClick={close}
                disabled={busy}
              >
                {t("取消")}
              </button>
              <button className="lm-btn lm-btn-primary" disabled={busy}>
                {busy ? t("处理中…") : title}
              </button>
            </footer>
          </form>
        </Modal>
      )}
      {receipt && (
        <Modal
          label={t("设备连接令牌")}
          className="lm-dialog"
          onClose={closeReceipt}
        >
          <DialogHeading title={t("设备连接令牌")} close={closeReceipt} />
          <div className="lm-dialog-body">
            <p className="lm-banner is-warn">
              {t(
                "此令牌只显示一次。请将它保存为权限 0600 的 loom-node.token。",
              )}
            </p>
            <label className="lm-field">
              <span className="lm-label">{t("一次性显示的令牌")}</span>
              <input
                className="lm-input mono"
                type={visible ? "text" : "password"}
                value={receipt.token}
                readOnly
                autoComplete="off"
              />
            </label>
            <div className="lm-actions">
              <button className="lm-btn" onClick={() => setVisible(!visible)}>
                {t(visible ? "隐藏令牌" : "显示令牌")}
              </button>
              <button
                className="lm-btn"
                onClick={() => void copyValue(receipt.token)}
              >
                {t("复制令牌")}
              </button>
            </div>
            <label className="lm-field">
              <span className="lm-label">{t("启动命令")}</span>
              <textarea
                className="lm-input mono"
                value={command}
                rows={2}
                readOnly
              />
            </label>
            <p className="lm-subtitle" role="status">
              {copy}
            </p>
          </div>
          <footer className="lm-dialog-foot">
            <button className="lm-btn" onClick={() => void copyValue(command)}>
              {t("复制启动命令")}
            </button>
            <button className="lm-btn lm-btn-primary" onClick={closeReceipt}>
              {t("关闭")}
            </button>
          </footer>
        </Modal>
      )}
    </section>
  );
}
