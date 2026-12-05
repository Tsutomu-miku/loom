import { z } from "zod";
import { nodeId } from "./nodes/protocol.js";

export const catalogSchema = z
  .object({
    tag: z.string().optional(),
    kind: z.enum(["script", "service", "adapter"]).optional(),
    keyword: z.string().optional(),
    enabled: z.boolean().optional(),
    compact: z.boolean().optional(),
    node_id: nodeId.optional(),
  })
  .strict();
export const describeSchema = z
  .object({ fqn: z.string().min(1).max(100), node_id: nodeId.optional() })
  .strict();
export const invokeSchema = describeSchema.extend({
  input: z.record(z.string(), z.unknown()).default({}),
  dry_run: z.boolean().default(false),
  confirmed: z.boolean().default(false),
  reason: z.string().max(500).optional(),
});
export const describeBatchSchema = z
  .object({
    fqns: z.array(describeSchema.shape.fqn).min(1).max(20),
    node_id: nodeId.optional(),
  })
  .strict();
const wait = z.number().int().min(0).max(30000).optional();
export const invokeBatchSchema = z
  .object({
    calls: z
      .array(
        describeSchema.extend({
          id: z.string().min(1).max(100).optional(),
          input: invokeSchema.shape.input,
        }),
      )
      .min(1)
      .max(10),
    wait_ms: wait,
  })
  .strict();

export const getSchema = z
  .object({
    run_id: z.string().regex(/^run_[a-f0-9-]{36}$/),
    logs: z.boolean().optional(),
    log_offset: z.number().int().min(0).optional(),
    log_limit: z.number().int().min(1).max(1000).default(50),
  })
  .strict();
export const listSchema = z
  .object({
    tool: z.string().optional(),
    action: z.string().optional(),
    node_id: nodeId.optional(),
    status: z
      .enum([
        "pending_approval",
        "queued",
        "running",
        "succeeded",
        "failed",
        "timed_out",
        "rejected",
      ])
      .optional(),
    limit: z.number().int().min(1).max(100).default(20),
    offset: z.number().int().min(0).default(0),
  })
  .strict();
export const draftSchema = z
  .object({
    manifest: z
      .string()
      .min(1)
      .max(256 * 1024),
  })
  .strict();

export const tools = {
  catalog_list: {
    schema: catalogSchema,
    description: "Search the catalog for tool and action summaries.",
  },
  describe_action: {
    schema: describeSchema,
    description:
      "Read a fully qualified action's input, risk, and output contracts.",
  },
  describe_actions: {
    schema: describeBatchSchema,
    description:
      "Read full contracts for up to 20 actions. Missing actions are reported individually.",
  },
  batch_invoke: {
    schema: invokeBatchSchema,
    description:
      "Run up to 10 read-only actions concurrently. A write or confirm action rejects the entire batch.",
  },
  invoke_action: {
    schema: invokeSchema.extend({
      wait_ms: wait,
    }),
    description:
      "Run an action with validated input. Final execution of confirm actions requires human approval.",
  },
  get_run: {
    schema: getSchema,
    description: "Read a run's status, result, and optional redacted logs.",
  },
  list_runs: {
    schema: listSchema,
    description: "List accessible runs, with pagination and optional filters.",
  },
  validate_draft: {
    schema: draftSchema,
    description:
      "Validate manifest YAML as text without installing or executing anything.",
  },
} as const;

export type ToolName = keyof typeof tools;
