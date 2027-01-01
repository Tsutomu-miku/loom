import { Button, Input } from "./ui/controls";
import { useLocale } from "./locale";
import { Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { JsonView } from "./panels";

export interface Command {
  label: string;
  kind: string;
  execute: () => void;
}
export function Modal({
  label,
  onClose,
  children,
  className = "",
}: {
  label: string;
  onClose: () => void;
  children: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={className}
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      {children}
    </dialog>
  );
}

export function DialogHeading({
  title,
  close,
  disabled,
}: {
  title: string;
  close(): void;
  disabled?: boolean;
}) {
  const { t } = useLocale();
  return (
    <header className="lm-dialog-head">
      <h2>{title}</h2>
      <Button
        variant="custom"
        type="button"
        className="lm-btn lm-btn-ghost lm-btn-sm lm-dialog-close"
        aria-label={t("关闭")}
        onClick={close}
        disabled={disabled}
      >
        <X size={16} />
      </Button>
    </header>
  );
}

export function CommandPalette({
  commands,
  search,
  onClose,
}: {
  commands: Command[];
  search: (q: string, signal: AbortSignal) => Promise<Command[]>;
  onClose: () => void;
}) {
  const { t } = useLocale();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const latest = useRef(search);
  latest.current = search;
  const [matches, setMatches] = useState<Command[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    setMatches([]);
    if (!query.trim()) return;
    const timer = setTimeout(() => {
      void latest.current(query.trim(), controller.signal).then((rows) => {
        if (!controller.signal.aborted) setMatches(rows);
      });
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);
  const list = [...matches, ...commands].filter((command) =>
    command.label.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const current = Math.min(active, Math.max(0, list.length - 1));
  const selected = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest" });
  }, [current]);
  function execute(command?: Command) {
    if (!command) return;
    onClose();
    command.execute();
  }
  function keyboard(event: KeyboardEvent) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (list.length)
        setActive(
          (current + (event.key === "ArrowDown" ? 1 : -1) + list.length) %
            list.length,
        );
    } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      execute(list[current]);
    }
  }
  return (
    <Modal label={t("命令面板")} className="palette" onClose={onClose}>
      <div className="palette-search">
        <Search size={16} />
        <Input
          autoFocus
          aria-label={t("搜索命令")}
          placeholder={t("搜索会话、记忆、容器、工作流或命令…")}
          role="combobox"
          aria-expanded="true"
          aria-controls="commands"
          aria-activedescendant={list.length ? `cmd-${current}` : undefined}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={keyboard}
        />
        <kbd>Esc</kbd>
      </div>
      <div
        className="palette-list"
        id="commands"
        role="listbox"
        aria-label={t("可用命令")}
      >
        {list.length ? (
          list.map((command, index) => (
            <Button
              variant="custom"
              type="button"
              role="option"
              tabIndex={-1}
              id={`cmd-${index}`}
              ref={index === current ? selected : undefined}
              aria-selected={index === current}
              key={index}
              onClick={() => execute(command)}
            >
              <span>{command.label}</span>
              <span>{t(command.kind)}</span>
            </Button>
          ))
        ) : (
          <p className="muted">{t("没有符合条件的命令")}</p>
        )}
      </div>
    </Modal>
  );
}

export function ConfirmDialog({
  title,
  details,
  input,
  onClose,
  onConfirm,
}: {
  title: string;
  details: string;
  input: unknown;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { t } = useLocale();
  return (
    <Modal label={title} className="lm-dialog" onClose={onClose}>
      <DialogHeading title={title} close={onClose} />
      <div className="lm-dialog-body">
        <p className="secondary">{details}</p>
        <JsonView data={input} />
      </div>
      <div className="lm-dialog-foot">
        <Button
          variant="custom"
          type="button"
          autoFocus
          className="lm-btn"
          onClick={onClose}
        >
          {t("取消")}
        </Button>
        <Button
          variant="custom"
          type="button"
          className="lm-btn lm-btn-destructive"
          onClick={onConfirm}
        >
          {t("确认执行")}
        </Button>
      </div>
    </Modal>
  );
}
