import { Button } from "./ui/controls";
import { localizePack, useLocale } from "./locale";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { Api, Pack, Plugin } from "./api";
import { errorMessage } from "./api";
import { Tag } from "./panels";
import { DialogHeading, Modal } from "./dialogs";
import { SourceDialog, sourceError } from "./source-dialog";

export function PluginsView({
  api,
  deviceKey,
  deviceSelector,
  deviceName,
  revision,
  refresh,
  notify,
}: {
  api: Api;
  deviceKey: string;
  deviceSelector?: ReactNode;
  deviceName: string;
  revision: string;
  refresh(): Promise<void>;
  notify(message: string): void;
}) {
  const { t, locale } = useLocale();
  const [loaded, setData] = useState<{
    api: Api;
    packs: Pack[];
    plugins: Plugin[];
  }>();
  const data = loaded?.api === api ? loaded : undefined;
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
      .then(([packs, plugins]) => setData({ api, packs, plugins }))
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
    <div className="lm-page">
      <div className="lm-page-head">
        <div>
          <h1 className="lm-title">{t("插件管理")}</h1>
          {deviceSelector}
        </div>
        <div className="lm-actions">
          <Button
            variant="custom"
            type="button"
            className="lm-btn lm-btn-primary"
            disabled={!!pending}
            onClick={() => {
              setError("");
              setAdding(true);
            }}
          >
            {t("+ 添加插件")}
          </Button>{" "}
          <Button
            size="sm"
            type="button"
            disabled={!!pending}
            onClick={() => void change()}
          >
            {t("重新加载插件")}
          </Button>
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
            <section className="lm-card plugin-list" aria-label={t("插件包")}>
              <h2 className="lm-card-head">{t("插件包")}</h2>
              {data.packs.map((pack) => (
                <article className="plugin-row lm-row" key={pack.id}>
                  <div className="lm-row-main">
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
                      <p
                        className="plugin-description"
                        title={localizePack(locale, pack.description, pack)}
                      >
                        {localizePack(locale, pack.description, pack)}
                      </p>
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
                  <div className="lm-actions plugin-actions">
                    <Button
                      variant="custom"
                      aria-pressed={pack.enabled}
                      aria-label={`${t(pack.enabled ? "停用" : "启用")} ${pack.id}`}
                      className="lm-btn lm-btn-sm"
                      type="button"
                      disabled={!!pending}
                      onClick={() => void change("packs", pack)}
                    >
                      {t(pack.enabled ? "停用" : "启用")}
                    </Button>
                    {pack.source_type === "git" && (
                      <Button
                        size="sm"
                        disabled={!!pending}
                        type="button"
                        onClick={() => void manage("update", "packs", pack.id)}
                      >
                        {t("检查并更新")}
                      </Button>
                    )}
                    {pack.installed_at && (
                      <Button
                        size="sm"
                        disabled={!!pending}
                        type="button"
                        onClick={() => {
                          setError("");
                          setRemoval({ item: pack, kind: "packs" });
                        }}
                      >
                        {t("卸载")}
                      </Button>
                    )}
                  </div>
                </article>
              ))}
            </section>
          )}
          <section className="lm-card plugin-list" aria-label={t("插件")}>
            <h2 className="lm-card-head">{t("插件")}</h2>
            {data.plugins.map((plugin) => (
              <article className="plugin-row lm-row" key={plugin.id}>
                <div className="lm-row-main">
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
                    <span
                      className={`lm-badge ${plugin.status === "active" ? "is-ok" : plugin.status === "error" ? "is-danger" : ""}`}
                    >
                      <i className="dot" aria-hidden="true" />
                      {t(
                        plugin.status === "active"
                          ? "运行中"
                          : plugin.status === "error"
                            ? "加载失败"
                            : "已停用",
                      )}
                    </span>
                  </h3>
                  {plugin.description && (
                    <p
                      className="plugin-description"
                      title={localizePack(
                        locale,
                        plugin.description,
                        packsById.get(plugin.pack_id ?? ""),
                        plugin,
                      )}
                    >
                      {localizePack(
                        locale,
                        plugin.description,
                        packsById.get(plugin.pack_id ?? ""),
                        plugin,
                      )}
                    </p>
                  )}
                  <div className="plugin-meta">
                    {plugin.source && (
                      <span title={plugin.source}>{plugin.source}</span>
                    )}
                    {plugin.pack_id && (
                      <span>
                        {localizePack(
                          locale,
                          packsById.get(plugin.pack_id)?.name ?? plugin.pack_id,
                          packsById.get(plugin.pack_id),
                        )}
                      </span>
                    )}
                    {!!plugin.actions.length && (
                      <span title={plugin.actions.join(", ")}>
                        Actions · {plugin.actions.length}
                      </span>
                    )}
                    {!!plugin.services.length && (
                      <span title={plugin.services.join(", ")}>
                        Services · {plugin.services.length}
                      </span>
                    )}
                    {!!plugin.ui?.slots.length && (
                      <span
                        title={Array.from(
                          new Set(plugin.ui.slots.map(({ slot }) => slot)),
                        ).join(", ")}
                      >
                        {t("界面扩展")} · {plugin.ui.slots.length}
                      </span>
                    )}
                  </div>
                  {plugin.error && (
                    <p className="plugin-error">{plugin.error}</p>
                  )}
                </div>
                {plugin.builtin ? (
                  <Tag>{t("内置")}</Tag>
                ) : (
                  <div className="lm-actions plugin-actions">
                    <Button
                      variant="custom"
                      aria-pressed={plugin.enabled}
                      aria-label={`${t(plugin.enabled ? "停用" : "启用")} ${plugin.id}`}
                      disabled={
                        !!pending ||
                        (!!plugin.pack_id &&
                          !data.packs.find(({ id }) => id === plugin.pack_id)
                            ?.enabled)
                      }
                      className="lm-btn lm-btn-sm"
                      type="button"
                      onClick={() => void change("plugins", plugin)}
                    >
                      {t(plugin.enabled ? "停用" : "启用")}
                    </Button>
                    {plugin.source_type === "git" && (
                      <Button
                        variant="custom"
                        type="button"
                        className="lm-btn lm-btn-sm"
                        disabled={!!pending}
                        onClick={() =>
                          void manage("update", "plugins", plugin.id)
                        }
                      >
                        {t("检查并更新")}
                      </Button>
                    )}
                    {plugin.installed_at && (
                      <Button
                        variant="custom"
                        type="button"
                        className="lm-btn lm-btn-sm"
                        disabled={!!pending}
                        onClick={() => {
                          setError("");
                          setRemoval({ item: plugin, kind: "plugins" });
                        }}
                      >
                        {t("卸载")}
                      </Button>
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
          key={deviceKey}
          deviceName={deviceName}
          deviceSelector={deviceSelector}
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
          className="lm-dialog"
          onClose={() => {
            if (!pending) setRemoval(undefined);
          }}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void manage("remove", removal.kind, removal.item.id);
            }}
          >
            <DialogHeading
              title={t(removal.kind === "packs" ? "卸载插件包" : "卸载插件")}
              close={() => setRemoval(undefined)}
              disabled={!!pending}
            />
            <div className="lm-dialog-body">
              <p>
                {removal.item.name} · {t("卸载后会保留源仓库和插件数据。")}
              </p>
              {error && (
                <p className="notice error" role="alert">
                  {error}
                </p>
              )}
            </div>
            <div className="lm-dialog-foot">
              <Button
                variant="custom"
                type="button"
                autoFocus
                className="lm-btn lm-btn-sm"
                disabled={!!pending}
                onClick={() => setRemoval(undefined)}
              >
                {t("取消")}
              </Button>
              <Button
                variant="custom"
                type="submit"
                className="lm-btn lm-btn-destructive"
                disabled={!!pending}
              >
                {t("卸载")}
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
