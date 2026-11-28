import { localizePack, useLocale } from "./locale";
import { useEffect, useState } from "react";
import type { Api, Pack, Plugin } from "./api";
import { errorMessage } from "./api";
import { Tag } from "./panels";
import { Modal } from "./dialogs";
import { SourceDialog, sourceError } from "./source-dialog";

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
  const [adding, setAdding] = useState(false);
  const [removal, setRemoval] = useState<{
    item: Pack | Plugin;
    kind: "packs" | "plugins";
  }>();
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
  async function manage(
    action: "update" | "remove",
    kind: "packs" | "plugins",
    id: string,
  ) {
    if (pending) return;
    setPending(id);
    setError("");
    try {
      const pack = kind === "packs";
      let message;
      if (action === "remove") {
        if (pack) await api.uninstallPack(id);
        else await api.uninstallPlugin(id);
        message = pack ? "插件包已卸载" : "插件已卸载";
      } else {
        const result = pack
          ? await api.updatePack(id)
          : await api.updatePlugin(id);
        message = result.updated ? "插件已更新" : "插件已是最新";
      }
      setRemoval(undefined);
      await refresh();
      notify(t(message));
    } catch (error) {
      setError(sourceError(error, t));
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
              setAdding(true);
            }}
          >
            {t("+ 添加插件")}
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
          {!!data.packs.length && (
            <section className="plugin-list" aria-label={t("插件包")}>
              <h2>{t("插件包")}</h2>
              {data.packs.map((pack) => (
                <article className="plugin-row" key={pack.id}>
                  <div>
                    <h3>
                      {localizePack(locale, pack.name, pack)}{" "}
                      <Tag>{pack.id}</Tag>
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
                        onClick={() => void manage("update", "packs", pack.id)}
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
                          setRemoval({ item: pack, kind: "packs" });
                        }}
                      >
                        {t("卸载")}
                      </button>
                    )}
                  </div>
                </article>
              ))}
            </section>
          )}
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
                      plugin,
                    )}{" "}
                    <Tag>{plugin.id}</Tag>{" "}
                    {plugin.version && <Tag>v{plugin.version}</Tag>}
                    {plugin.source_type === "git" && (
                      <Tag>
                        Git · {plugin.ref ?? "HEAD"}
                        {plugin.commit && "@" + plugin.commit.slice(0, 8)}
                        {plugin.subpath && " · " + plugin.subpath}
                      </Tag>
                    )}
                    {plugin.source_type === "local" && (
                      <Tag>{t("本地目录")}</Tag>
                    )}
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
                  {plugin.description && (
                    <p>
                      {localizePack(
                        locale,
                        plugin.description,
                        packsById.get(plugin.pack_id ?? ""),
                        plugin,
                      )}
                    </p>
                  )}
                  {plugin.source && (
                    <p className="mono" title={plugin.commit}>
                      {plugin.source}
                    </p>
                  )}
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
                  <div className="pack-buttons">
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
                    {plugin.source_type === "git" && (
                      <button
                        type="button"
                        className="button"
                        disabled={!!pending}
                        onClick={() =>
                          void manage("update", "plugins", plugin.id)
                        }
                      >
                        {t("检查并更新")}
                      </button>
                    )}
                    {plugin.installed_at && (
                      <button
                        type="button"
                        className="button"
                        disabled={!!pending}
                        onClick={() => {
                          setError("");
                          setRemoval({ item: plugin, kind: "plugins" });
                        }}
                      >
                        {t("卸载")}
                      </button>
                    )}
                  </div>
                )}
              </article>
            ))}
          </section>
        </>
      )}
      {adding && (
        <SourceDialog
          api={api}
          packs={data?.packs ?? []}
          close={() => setAdding(false)}
          installed={async () => {
            await refresh();
            setAdding(false);
            notify(t("插件已安装"));
          }}
        />
      )}
      {removal && (
        <Modal
          label={t("卸载")}
          className="confirm-dialog"
          onClose={() => {
            if (!pending) setRemoval(undefined);
          }}
        >
          <form
            className="confirm-body"
            onSubmit={(event) => {
              event.preventDefault();
              void manage("remove", removal.kind, removal.item.id);
            }}
          >
            <h2>{t(removal.kind === "packs" ? "卸载插件包" : "卸载插件")}</h2>
            <p>
              {removal.item.name} · {t("卸载后会保留源仓库和插件数据。")}
            </p>
            {error && (
              <p className="notice error" role="alert">
                {error}
              </p>
            )}
            <div className="confirm-actions">
              <button
                type="button"
                className="button"
                disabled={!!pending}
                onClick={() => setRemoval(undefined)}
              >
                {t("取消")}
              </button>
              <button type="submit" className="primary" disabled={!!pending}>
                {t("卸载")}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
