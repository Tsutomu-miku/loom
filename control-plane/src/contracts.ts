import { readFileSync } from "node:fs";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import type { ErrorObject, ValidateFunction } from "ajv";
import { parse } from "yaml";
import type { PackManifest, PluginManifest, Profile } from "./kernel/types.js";

export type JsonObject = Record<string, unknown>;
export type Risk = "read" | "write" | "confirm";

export interface Action {
  id: string;
  name: string;
  description: string;
  risk: Risk;
  confirm_always?: boolean;
  supports_dry_run?: boolean;
  timeout_seconds?: number;
  concurrency_key?: string;
  concurrency_policy?: "queue" | "reject";
  input_schema?: JsonObject;
  output_schema?: JsonObject;
  examples?: unknown[];
  execution: {
    type: "command" | "http" | "host";
    command?: string[];
    workdir?: string;
  };
}

export interface Manifest {
  id: string;
  name: string;
  version: string;
  kind: "script" | "service" | "adapter";
  description: string;
  tags?: string[];
  enabled?: boolean;
  config_schema?: JsonObject;
  ui?: { mode: "none" | "link" | "embed"; url?: string; label?: string };
  actions: Action[];
}

export interface Invocation {
  run_id: string;
  tool_id: string;
  action_id: string;
  dry_run: boolean;
  trigger: "human" | "agent" | "schedule";
  actor: string;
  reason?: string;
  input: JsonObject;
}

export interface Result extends JsonObject {
  ok: boolean;
  summary: string;
  data?: JsonObject;
}

export const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const ajv = new Ajv2020.default({
  allErrors: true,
  strict: true,
  strictRequired: false,
});
addFormats.default(ajv);
const checks = [
  new WeakMap<JsonObject, ValidateFunction>(),
  new WeakMap<JsonObject, ValidateFunction>(),
] as const;

function compileSchema(schema: JsonObject, applyDefaults: boolean) {
  const cache = checks[applyDefaults ? 0 : 1];
  const existing = cache.get(schema);
  if (existing) return existing;
  const engine = new Ajv2020.default({
    allErrors: true,
    strict: true,
    strictRequired: false,
    useDefaults: applyDefaults,
    ownProperties: true,
  });
  addFormats.default(engine);
  engine.addKeyword({ keyword: "x-secret", schemaType: "boolean" });
  const compiled = engine.compile(schema);
  cache.set(schema, compiled);
  return compiled;
}

const schemas = [
  "manifest",
  "action-invocation",
  "event",
  "plugin",
  "pack",
  "profile",
] as const;
const ids = schemas.map((name) => {
  const source = readFileSync(
    new URL(`../../specs/${name}.schema.json`, import.meta.url),
    "utf8",
  );
  const schema = JSON.parse(source);
  ajv.addSchema(schema);
  return String(schema.$id);
});

export const validateInvocation = ajv.getSchema<Invocation>(
  `${ids[1]}#/$defs/InvocationRequest`,
)!;
export const validateResult: ValidateFunction<Result> = ajv.getSchema<Result>(
  `${ids[1]}#/$defs/InvocationResult`,
)!;
export const validateEvent = ajv.getSchema(ids[2]!)!;
const validateManifest: ValidateFunction<Manifest> = ajv.getSchema<Manifest>(
  ids[0]!,
)!;

export function validationErrors(errors?: ErrorObject[] | null): string[] {
  return (errors ?? []).map(({ instancePath, keyword, params, message }) => {
    const field =
      keyword === "required"
        ? `/${params.missingProperty}`
        : keyword === "additionalProperties"
          ? `/${params.additionalProperty}`
          : "";
    return `${instancePath}${field || ""} ${message}`.trim();
  });
}

export function validateValue(
  schema: JsonObject | undefined,
  value: unknown,
  applyDefaults = true,
): string[] {
  if (!schema) return [];
  const validate = compileSchema(schema, applyDefaults);
  return validate(value) ? [] : validationErrors(validate.errors);
}

export function loadManifest(source: string): {
  manifest?: Manifest;
  errors: string[];
} {
  let manifest: unknown;
  try {
    manifest = parse(source, { maxAliasCount: 0 });
  } catch {
    return { errors: ["manifest.yaml contains invalid YAML"] };
  }
  if (!validateManifest(manifest))
    return { errors: validationErrors(validateManifest.errors) };
  const errors: string[] = [];
  const actionIds = new Set<string>();
  const compile = (
    schema: JsonObject | undefined,
    path: string,
    applyDefaults = true,
  ) => {
    if (!schema) return;
    try {
      compileSchema(schema, applyDefaults);
    } catch (error) {
      errors.push(`${path}: ${(error as Error).message}`);
    }
  };
  compile(manifest.config_schema, "/config_schema");
  for (const [index, action] of manifest.actions.entries()) {
    if (actionIds.has(action.id))
      errors.push(`/actions/${index}/id must be unique`);
    actionIds.add(action.id);
    compile(action.input_schema, `/actions/${index}/input_schema`);
    compile(action.output_schema, `/actions/${index}/output_schema`, false);
  }
  return errors.length ? { errors } : { manifest, errors };
}

type KernelContracts = {
  plugin: PluginManifest;
  pack: PackManifest;
  profile: Profile;
};
export function parseKernelContract<K extends keyof KernelContracts>(
  kind: K,
  source: string,
): KernelContracts[K] {
  const id = `https://nas-hub.local/specs/${kind}.schema.json`;
  const validator = ajv.getSchema<KernelContracts[K]>(id)!;
  const value: unknown = parse(source, { maxAliasCount: 0 });
  if (!validator(value))
    throw new Error(validationErrors(validator.errors).join("; "));
  return value as KernelContracts[K];
}

export function checkAction(action: Action) {
  const validator = ajv.getSchema(`${ids[0]}#/$defs/Action`)!;
  const candidate =
    action.execution.type === "host"
      ? { ...action, execution: { type: "command", command: ["host"] } }
      : action;
  if (!validator(candidate))
    throw new Error(validationErrors(validator.errors).join("; "));
  if (action.input_schema) compileSchema(action.input_schema, true);
  if (action.output_schema) compileSchema(action.output_schema, false);
}
