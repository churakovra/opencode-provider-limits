import { Rpc } from "@opencode/plugin/rpc"
import type { ProviderRef, Row } from "./types"

// JSON Schema cannot infer TypeScript types, so `src/types.ts` mirrors these
// shapes. Keep the two in sync when a field changes.
const row = {
  type: "object",
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    ok: { type: "boolean" },
    remainingPercent: { type: "number" },
    resetsAt: { type: "number" },
    error: { type: "string" },
    source: { type: "string", enum: ["opencode", "codex", "go"] },
    identity: { type: "string" },
    sourceErrors: {
      type: "object",
      properties: {
        opencode: { type: "string" },
        codex: { type: "string" },
        go: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  required: ["id", "name", "ok", "remainingPercent", "resetsAt", "error"],
  additionalProperties: false,
} as const

const provider = {
  type: "object",
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    integrationID: { type: "string" },
    canonical: { type: "string" },
  },
  required: ["id", "name"],
  additionalProperties: false,
} as const

export const ProviderLimitsRpc = Rpc.define({
  id: "provider-limits",
  methods: {
    snapshot: {
      input: {
        type: "object",
        properties: {
          window: { type: "string", enum: ["5h", "weekly"] },
        },
        required: ["window"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          providers: { type: "array", items: provider },
          items: { type: "array", items: row },
        },
        required: ["providers", "items"],
        additionalProperties: false,
      },
    },
  },
  events: {},
})

export type Snapshot = {
  providers: ProviderRef[]
  items: Row[]
}
