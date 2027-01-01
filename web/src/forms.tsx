import { Button, Input } from "./ui/controls";
import { useLocale } from "./locale";
import { ChevronDown } from "lucide-react";
import { isRecord } from "./api";
import type { Contract, Json, Schema } from "./api";

export type Draft = Record<string, string | boolean>;

const fieldType = (schema: Schema) => schema.type;
const isJson = (schema: Schema) =>
  !["string", "boolean", "number", "integer"].includes(
    String(fieldType(schema)),
  );

export const fieldEntries = (schema: Schema | undefined) =>
  Object.entries(schema?.properties ?? {});

export function asDraft(contract: Contract, input: Json = {}): Draft {
  if (!fieldEntries(contract.input_schema).length) {
    return {
      "": Object.keys(input).length ? JSON.stringify(input, null, 2) : "",
    };
  }
  const draft: Draft = {};
  for (const [name, schema] of fieldEntries(contract.input_schema)) {
    if (schema["x-secret"]) continue;
    const value = Object.hasOwn(input, name) ? input[name] : schema.default;
    if (value === undefined) {
      if (
        schema.type === "boolean" &&
        contract.input_schema?.required?.includes(name)
      )
        draft[name] = false;
      continue;
    }
    if (schema.enum)
      draft[name] = String(
        schema.enum.findIndex((item) => Object.is(item, value)),
      );
    else if (schema.type === "boolean") draft[name] = value === true;
    else if (isJson(schema)) draft[name] = JSON.stringify(value);
    else draft[name] = String(value);
  }
  return draft;
}

export function asInput(contract: Contract, draft: Draft) {
  const fields = fieldEntries(contract.input_schema);
  const input: Json = {};
  const errors: Record<string, string> = {};
  if (!fields.length) {
    const source = draft[""];
    if (typeof source === "string" && source.trim()) {
      try {
        const parsed: unknown = JSON.parse(source);
        if (!isRecord(parsed)) throw new Error();
        return { input: parsed, errors };
      } catch {
        errors[""] = "请输入 JSON 对象";
      }
    }
    return { input, errors };
  }
  for (const [name, schema] of fields) {
    const value = Object.hasOwn(draft, name) ? draft[name] : undefined;
    const required = contract.input_schema?.required?.includes(name);
    if (value === undefined || value === "") {
      if (value === "" && schema.type === "string" && !schema.enum) {
        // Clearing an optional property with a default lets the API apply that default.
        if (required && schema.default === undefined) errors[name] = "必填";
        else if (required) input[name] = "";
      } else if (required && schema.default === undefined)
        errors[name] = "必填";
      continue;
    }
    if (schema.enum) {
      const index = Number(value);
      if (index >= 0 && index < schema.enum.length)
        input[name] = schema.enum[index];
      else if (required) errors[name] = "请选择";
    } else if (schema.type === "number" || schema.type === "integer") {
      const parsed = Number(value);
      if (
        !Number.isFinite(parsed) ||
        (schema.type === "integer" && !Number.isInteger(parsed))
      ) {
        errors[name] = schema.type === "integer" ? "请输入整数" : "请输入数字";
      } else input[name] = parsed;
    } else if (isJson(schema)) {
      try {
        input[name] = JSON.parse(String(value));
      } catch {
        errors[name] = "请输入有效的 JSON";
      }
    } else input[name] = value;
  }
  return { input, errors };
}

export function publicInput(value: unknown, schema?: Schema): unknown {
  if (schema?.["x-secret"]) return "[REDACTED]";
  if (Array.isArray(value))
    return value.map((item) =>
      publicInput(item, isRecord(schema?.items) ? schema.items : undefined),
    );
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      /(?:secret|password|passwd|token|api[_-]?key|authorization|cookie|credential)/i.test(
        key,
      )
        ? "[REDACTED]"
        : publicInput(item, schema?.properties?.[key]),
    ]),
  );
}

export function Switch({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Button
      variant="custom"
      className="switch"
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      onClick={() => onChange(!checked)}
    >
      <span className="switch-track" aria-hidden="true" />
      <span>{label}</span>
    </Button>
  );
}

export function SchemaForm({
  contract,
  draft,
  dryRun,
  errors,
  onChange,
  onDryRun,
  onPreset,
  submit,
  localize,
}: {
  contract: Contract;
  draft: Draft;
  dryRun: boolean;
  errors: Record<string, string>;
  onChange: (key: string, value: string | boolean) => void;
  onDryRun: (value: boolean) => void;
  onPreset: (input: Json) => void;
  submit: React.ReactNode;
  localize: (text: string) => string;
}) {
  const { t } = useLocale();
  const fields = fieldEntries(contract.input_schema);
  const canUseJson =
    !fields.length && contract.input_schema?.additionalProperties !== false;
  return (
    <div className="schema-bar" role="group" aria-label={t("动作参数")}>
      {fields.map(([key, schema]) => {
        const id = `input-${key}`;
        const value = Object.hasOwn(draft, key) ? draft[key] : undefined;
        const error = Object.hasOwn(errors, key) ? errors[key] : undefined;
        const label = localize(schema.title ?? key);
        const choice = schema.enum;
        const stringValue = typeof value === "string" ? value : "";
        const attributes = {
          id,
          "aria-invalid": !!error,
          "aria-describedby": error ? `${id}-error` : undefined,
          title: schema.description && localize(schema.description),
          value: stringValue,
          onChange: (
            event: React.ChangeEvent<
              HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
            >,
          ) => onChange(key, event.target.value),
        };
        return (
          <div className="field" key={key}>
            {schema.type === "boolean" ? (
              <Switch
                label={label}
                checked={value === true}
                onChange={(next) => onChange(key, next)}
              />
            ) : (
              <>
                <label htmlFor={id}>{label}</label>
                {choice &&
                choice.length <= 4 &&
                choice.every((item) => typeof item === "string") ? (
                  <div
                    className="segment"
                    role="group"
                    id={id}
                    aria-label={label}
                  >
                    {choice.map((item, index) => (
                      <Button
                        variant="custom"
                        key={index}
                        type="button"
                        aria-pressed={stringValue === String(index)}
                        onClick={() => onChange(key, String(index))}
                      >
                        {String(item)}
                      </Button>
                    ))}
                  </div>
                ) : choice ? (
                  <span className="select-wrap">
                    <select {...attributes}>
                      <option value="">{t("选择")}</option>
                      {choice.map((item, index) => (
                        <option key={index} value={index}>
                          {String(item)}
                        </option>
                      ))}
                    </select>
                    <ChevronDown aria-hidden="true" />
                  </span>
                ) : isJson(schema) ? (
                  <textarea
                    {...attributes}
                    className="mono"
                    rows={2}
                    spellCheck={false}
                  />
                ) : (
                  <Input
                    {...attributes}
                    autoComplete="off"
                    className="mono"
                    type={
                      schema["x-secret"]
                        ? "password"
                        : schema.type === "integer" || schema.type === "number"
                          ? "number"
                          : "text"
                    }
                    step={
                      schema.type === "integer"
                        ? 1
                        : schema.type === "number"
                          ? "any"
                          : undefined
                    }
                  />
                )}
              </>
            )}
            {error && (
              <small className="field-error" id={`${id}-error`}>
                {t(error)}
              </small>
            )}
          </div>
        );
      })}
      {canUseJson && (
        <div className="field">
          <label htmlFor="input-json">{t("参数 JSON")}</label>
          <textarea
            id="input-json"
            className="mono"
            rows={2}
            placeholder="{}"
            spellCheck={false}
            aria-invalid={!!errors[""]}
            value={String(draft[""] ?? "")}
            onChange={(event) => onChange("", event.target.value)}
          />
          {errors[""] && <small className="field-error">{t(errors[""])}</small>}
        </div>
      )}
      {!fields.length && !canUseJson && !contract.supports_dry_run && (
        <span className="muted">{t("此动作无需参数")}</span>
      )}
      {!!contract.examples?.length && (
        <div className="field examples">
          <span className="field-label">{t("预设")}</span>
          <div className="segment" role="group" aria-label={t("参数预设")}>
            {contract.examples.map((example, index) => (
              <Button
                variant="custom"
                type="button"
                key={index}
                onClick={() => onPreset(example.input)}
              >
                {localize(example.title)}
              </Button>
            ))}
          </div>
        </div>
      )}
      <div className="form-submit">
        {contract.supports_dry_run && (
          <Switch label={t("预演")} checked={dryRun} onChange={onDryRun} />
        )}
        {submit}
      </div>
    </div>
  );
}
