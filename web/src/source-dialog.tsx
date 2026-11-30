import { useState } from "react";
import type { ReactNode } from "react";
import { ApiError, errorMessage } from "./api";
import type { Api, Pack, SourcePreview } from "./api";
import { DialogHeading, Modal } from "./dialogs";
import { localizePack, useLocale } from "./locale";
import { Tag } from "./panels";

const examples = [
  ["GitHub 仓库", "https://github.com/Tsutomu-miku/loom-plugins"],
  [
    "单个插件",
    "https://github.com/Tsutomu-miku/loom-plugins/tree/main/plugins/subscriptions",
  ],
  ["本地目录", "/home/node/workspaces/my-plugin"],
] as const;
const failures: Record<string, string> = {
  auth_required:
    "无法访问私有仓库。请检查服务器的 GitHub 凭据或使用已授权的 SSH 地址。",
  network_error: "无法连接源码仓库。请检查 NAS 网络或代理。",
  path_not_found: "找不到链接中的分支或目录。",
  invalid_manifest: "该来源没有有效的插件或 Pack 清单。",
  invalid_source: "链接无效。请检查链接，并移除其中的用户名或密码。",
  source_changed: "仓库内容已变化。请返回重新解析。",
  id_conflict: "插件 ID 已安装，或尚未选择完整的迁移范围。",
  activation_failed: "插件加载失败，原有安装仍可用。",
  non_fast_forward: "远端提交不是当前版本的快进更新。",
};
export function sourceError(error: unknown, t: (value: string) => string) {
  const code = error instanceof ApiError ? error.details[0] : undefined;
  return code && failures[code] ? t(failures[code]) : t(errorMessage(error));
}

export function SourceDialog({
  api,
  deviceName,
  deviceSelector,
  packs,
  close,
  installed,
}: {
  api: Api;
  deviceName: string;
  deviceSelector?: ReactNode;
  packs: Pack[];
  close(): void;
  installed(): Promise<void>;
}) {
  const { t, locale } = useLocale();
  const [input, setInput] = useState("");
  const [preview, setPreview] = useState<SourcePreview>();
  const [chosen, setChosen] = useState<string[]>([]);
  const [migrate, setMigrate] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const candidates = packs.filter(
    (pack) =>
      pack.plugins.length > 0 &&
      pack.plugins.every((id) =>
        preview?.items.some(
          (item) =>
            item.kind === "plugin" &&
            item.id === id &&
            item.pack_id === pack.id,
        ),
      ),
  );
  const replacements = migrate ? candidates.map(({ id }) => id) : [];
  const complete = replacements.every((id) =>
    preview?.items
      .filter((item) => item.pack_id === id)
      .every((item) => chosen.includes(item.subpath)),
  );
  async function submit() {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      if (!preview) {
        const result = await api.inspectSource(input.trim());
        setPreview(result);
        setChosen(
          result.items
            .filter((item) => !item.already_installed)
            .map((item) => item.subpath),
        );
      } else {
        await api.installSource(
          input.trim(),
          chosen,
          preview.resolved_commit,
          replacements,
        );
        await installed();
      }
    } catch (error) {
      setError(sourceError(error, t));
    } finally {
      setPending(false);
    }
  }
  function toggleMigration(on: boolean) {
    const paths =
      preview?.items
        .filter(
          (item) =>
            item.pack_id && candidates.some((pack) => pack.id === item.pack_id),
        )
        .map((item) => item.subpath) ?? [];
    setMigrate(on);
    setChosen(
      on
        ? [...new Set([...chosen, ...paths])]
        : chosen.filter((path) => !paths.includes(path)),
    );
  }
  const label = preview ? "确认安装" : "添加插件";
  return (
    <Modal
      label={t(label)}
      className="lm-dialog lm-dialog--lg"
      onClose={() => {
        if (!pending) close();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <DialogHeading title={t(label)} close={close} disabled={pending} />
        <div className="lm-dialog-body">
          <div className="lm-actions">
            <span className="lm-subtitle">
              {t("目标设备")} · {deviceName}
            </span>
            {deviceSelector && (
              <fieldset disabled={pending} className="source-device">
                {deviceSelector}
              </fieldset>
            )}
          </div>
          {!preview ? (
            <div className="pack-form">
              <label>
                {t("GitHub 源码链接或服务器路径")}
                <input
                  required
                  autoFocus
                  value={input}
                  maxLength={2000}
                  onChange={(event) => setInput(event.target.value)}
                />
              </label>
              <details>
                <summary>{t("安装示例")}</summary>
                <div className="source-examples">
                  {examples.map(([name, value]) => (
                    <button
                      disabled={pending}
                      type="button"
                      className="lm-btn"
                      key={name}
                      title={value}
                      onClick={() => setInput(value)}
                    >
                      {t(name)}
                    </button>
                  ))}
                </div>
              </details>
            </div>
          ) : (
            <>
              <p className="mono source-address">
                {preview.source}
                {preview.resolved_commit &&
                  " @ " + preview.resolved_commit.slice(0, 8)}
              </p>
              {!!candidates.length && (
                <label className="source-migrate lm-check">
                  <input
                    type="checkbox"
                    checked={migrate}
                    disabled={pending}
                    onChange={(event) => toggleMigration(event.target.checked)}
                  />
                  {t("迁移已有插件包中的插件，保留数据和设置")}
                </label>
              )}
              <div className="source-items">
                {preview.items.map((item) => (
                  <label className="source-item lm-check" key={item.subpath}>
                    <input
                      type="checkbox"
                      checked={chosen.includes(item.subpath)}
                      disabled={
                        pending ||
                        (item.already_installed &&
                          !replacements.includes(item.pack_id ?? ""))
                      }
                      onChange={(event) =>
                        setChosen(
                          event.target.checked
                            ? [...chosen, item.subpath]
                            : chosen.filter((path) => path !== item.subpath),
                        )
                      }
                    />
                    <span>
                      <strong>
                        {localizePack(locale, item.name, undefined, item)}
                      </strong>{" "}
                      <Tag>v{item.version}</Tag>{" "}
                      {item.already_installed && <Tag>{t("已安装")}</Tag>}
                      <small className="mono muted">
                        {item.subpath || item.id}
                      </small>
                      <small>
                        {localizePack(
                          locale,
                          item.description,
                          undefined,
                          item,
                        )}
                      </small>
                      {!!item.actions.length && (
                        <small>
                          {item.actions
                            .map((action) =>
                              localizePack(
                                locale,
                                action.name,
                                undefined,
                                item,
                              ),
                            )
                            .join(" · ")}
                        </small>
                      )}
                      {!!item.plugins.length && (
                        <small className="mono">
                          {item.plugins.join(" · ")}
                        </small>
                      )}
                    </span>
                  </label>
                ))}
              </div>
            </>
          )}
          {error && (
            <p className="notice error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="lm-dialog-foot">
          {preview && (
            <button
              className="lm-btn"
              type="button"
              disabled={pending}
              onClick={() => {
                setPreview(undefined);
                setChosen([]);
                setMigrate(false);
                setError("");
              }}
            >
              {t("返回")}
            </button>
          )}
          <button
            className="lm-btn"
            type="button"
            disabled={pending}
            onClick={close}
          >
            {t("取消")}
          </button>
          <button
            className="lm-btn lm-btn-primary"
            type="submit"
            disabled={
              pending || (preview ? !chosen.length || !complete : !input.trim())
            }
          >
            {pending
              ? t("处理中…")
              : preview
                ? t("安装所选") + " (" + chosen.length + ")"
                : t("解析来源")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
