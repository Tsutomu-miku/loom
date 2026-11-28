import { localizePack, useLocale } from "./locale";
import { useEffect, useState } from "react";
import type { Api, Pack, Plugin } from "./api";
import { errorMessage } from "./api";
import { Tag } from "./panels";
import { Modal } from "./dialogs";

export function PluginsView({
  api,
  revision,
  refresh,
  notify,
}: {
  api: Api;
  revision: string;
  refresh(): Promise<void>;
  notify(message: string): void;
}) {
  const { t, locale } = useLocale();
  const [data, setData] = useState<{ packs: Pack[]; plugins: Plugin[] }>();
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState<"install" | Pack>();
  const [source, setSource] = useState("");
  const [ref, setRef] = useState("");
  const [sourceType, setSourceType] = useState<"git" | "local">("git");
  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      api.packs(controller.signal),
      api.plugins(controller.signal),
    ])
      .then(([packs, plugins]) => setData({ packs, plugins }))
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(failure));
      });
    return () => controller.abort();
  }, [api, revision]);

  async function change(kind?: "packs" | "plugins", item?: Pack | Plugin) {
    if (pending) return;
    setPending(item?.id ?? "reload");
    setError("");
    try {
      if (kind && item) await api.toggle(kind, item.id, !item.enabled);
      else await api.reloadPlugins();
      await refresh();
      notify(
        item
          ? locale === "en"
            ? `${localizePack(locale, item.name, kind === "packs" ? (item as Pack) : packsById.get((item as Plugin).pack_id ?? ""))} ${item.enabled ? "disabled" : "enabled"}`
            : `${item.name}已${item.enabled ? "停用" : "启用"}`
          : t("插件已重新加载"),
      );
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending("");
    }
  }

  const packsById = new Map(data?.packs.map((pack) => [pack.id, pack]));
  async function manage(kind: "install" | "update" | "remove", id?: string) {
    if (pending) return;
    setPending(id ?? kind);
    setError("");
    try {
      const label =
        kind === "install"
          ? (await api.installPack(
              source,
              sourceType === "git" ? ref : "",
              sourceType,
            ),
            "插件包已安装")
          : kind === "remove" && id
            ? (await api.uninstallPack(id), "插件包已卸载")
            : id && (await api.updatePack(id)).updated
              ? "插件包已更新"
              : "插件包已是最新";
      setDialog(undefined);
      if (kind === "install") {
        setSource("");
        setRef("");
      }
      await refresh();
      notify(t(label));
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending("");
    }
  }
  return (
    <>
      <div className="view-head plugin-view-head">
        <h1>{t("插件管理")}</h1>
        <div>
          <button
            type="button"
            className="primary"
            disabled={!!pending}
            onClick={() => {
              setError("");
              setDialog("install");
            }}
          >
            {t("+ 安装插件包")}
          </button>{" "}
          <button
            className="button"
            type="button"
            disabled={!!pending}
            onClick={() => void change()}
          >
            {t("重新加载插件")}
          </button>
        </div>
      </div>
      {error && (
        <p className="notice error" role="alert">
          {t(error)}
        </p>
      )}
      {!data ? (
        <div className="empty">{t("正在读取插件与 Pack…")}</div>
      ) : (
        <>
          <section className="plugin-list" aria-label={t("插件包")}>
            <h2>{t("插件包")}</h2>
            {!data.packs.length && (
              <p className="muted">
                {t("输入外部插件仓库地址即可安装插件包。")}
              </p>
            )}
            {data.packs.map((pack) => (
              <article className="plugin-row" key={pack.id}>
                <div>
                  <h3>
                    {localizePack(locale, pack.name, pack)} <Tag>{pack.id}</Tag>
                    {pack.version && <Tag>v{pack.version}</Tag>}
                    {pack.source_type && (
                      <Tag>
                        {pack.source_type === "git"
                          ? "Git · " +
                            (pack.ref ?? "HEAD") +
                            (pack.commit ? "@" + pack.commit.slice(0, 8) : "")
                          : t("本地目录")}
                      </Tag>
                    )}
                  </h3>
                  {pack.description && (
                    <p>{localizePack(locale, pack.description, pack)}</p>
                  )}
                  {!!pack.plugins.length && (
                    <p className="mono">{pack.plugins.join(" · ")}</p>
                  )}
                  {pack.error && <p className="plugin-error">{pack.error}</p>}
                  {pack.source && (
                    <p className="mono" title={pack.commit}>
                      {pack.source}
                    </p>
                  )}
                </div>
                <div className="pack-buttons">
                  <button
                    aria-pressed={pack.enabled}
                    aria-label={`${t(pack.enabled ? "停用" : "启用")} ${pack.id}`}
                    className="button"
                    type="button"
                    disabled={!!pending}
                    onClick={() => void change("packs", pack)}
                  >
                    {t(pack.enabled ? "停用" : "启用")}
                  </button>
                  {pack.source_type === "git" && (
                    <button
                      className="button"
                      disabled={!!pending}
                      type="button"
                      onClick={() => void manage("update", pack.id)}
                    >
                      {t("检查并更新")}
                    </button>
                  )}
                  {pack.installed_at && (
                    <button
                      className="button"
                      disabled={!!pending}
                      type="button"
                      onClick={() => {
                        setError("");
                        setDialog(pack);
                      }}
                    >
                      {t("卸载")}
                    </button>
                  )}
                </div>
              </article>
            ))}
          </section>
          <section className="plugin-list" aria-label={t("插件")}>
            <h2>{t("插件")}</h2>
            {data.plugins.map((plugin) => (
              <article className="plugin-row" key={plugin.id}>
                <div>
                  <h3>
                    {localizePack(
                      locale,
                      plugin.name,
                      packsById.get(plugin.pack_id ?? ""),
                    )}{" "}
                    <Tag>{plugin.id}</Tag>{" "}
                    {plugin.version && <Tag>v{plugin.version}</Tag>}
                  </h3>
                  <p>
                    {t(
                      plugin.status === "active"
                        ? "运行中"
                        : plugin.status === "error"
                          ? "加载失败"
                          : "已停用",
                    )}
                    {plugin.pack_id &&
                      ` · ${localizePack(locale, packsById.get(plugin.pack_id)?.name ?? plugin.pack_id, packsById.get(plugin.pack_id))}`}
                  </p>
                  {!!plugin.actions.length && (
                    <p className="mono">
                      Actions · {plugin.actions.join(", ")}
                    </p>
                  )}
                  {!!plugin.services.length && (
                    <p className="mono">
                      Services · {plugin.services.join(", ")}
                    </p>
                  )}
                  {!!plugin.ui?.slots.length && (
                    <p>
                      {t("界面扩展")} ·{" "}
                      {Array.from(
                        new Set(plugin.ui.slots.map(({ slot }) => slot)),
                      ).join(", ")}
                    </p>
                  )}
                  {plugin.error && (
                    <p className="plugin-error">{plugin.error}</p>
                  )}
                </div>
                {plugin.builtin ? (
                  <Tag>{t("内置")}</Tag>
                ) : (
                  <button
                    aria-pressed={plugin.enabled}
                    aria-label={`${t(plugin.enabled ? "停用" : "启用")} ${plugin.id}`}
                    disabled={
                      !!pending ||
                      (!!plugin.pack_id &&
                        !data.packs.find(({ id }) => id === plugin.pack_id)
                          ?.enabled)
                    }
                    className="button"
                    type="button"
                    onClick={() => void change("plugins", plugin)}
                  >
                    {t(plugin.enabled ? "停用" : "启用")}
                  </button>
                )}
              </article>
            ))}
          </section>
        </>
      )}
      {dialog && (
        <Modal
          label={t(dialog === "install" ? "安装插件包" : "卸载插件包")}
          className="confirm-dialog"
          onClose={() => {
            if (!pending) setDialog(undefined);
          }}
        >
          <form
            className="confirm-body"
            onSubmit={(event) => {
              event.preventDefault();
              if (dialog === "install") void manage("install");
              else void manage("remove", dialog.id);
            }}
          >
            <h2>{t(dialog === "install" ? "安装插件包" : "卸载插件包")}</h2>
            {dialog === "install" ? (
              <div className="pack-form">
                <label>
                  {t("来源类型")}
                  <select
                    value={sourceType}
                    onChange={(e) =>
                      setSourceType(e.target.value as "git" | "local")
                    }
                  >
                    <option value="git">Git</option>
                    <option value="local">{t("本地目录")}</option>
                  </select>
                </label>
                <label>
                  {t("Git 地址或服务器路径")}
                  <input
                    required
                    autoFocus
                    value={source}
                    onChange={(e) => setSource(e.target.value)}
                  />
                </label>
                {sourceType === "git" && (
                  <label>
                    {t("分支、标签或提交（可选）")}
                    <input
                      value={ref}
                      onChange={(e) => setRef(e.target.value)}
                    />
                  </label>
                )}
                <p className="muted">{t("请使用你信任的插件仓库。")}</p>
              </div>
            ) : (
              <p>
                {dialog.name} · {t("卸载后会保留源仓库和插件数据。")}
              </p>
            )}
            {error && (
              <p className="notice error" role="alert">
                {t(error)}
              </p>
            )}
            <div className="confirm-actions">
              <button
                type="button"
                className="button"
                disabled={!!pending}
                onClick={() => setDialog(undefined)}
              >
                {t("取消")}
              </button>
              <button type="submit" className="primary" disabled={!!pending}>
                {t(dialog === "install" ? "安装" : "卸载")}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
