import { afterEach, describe, expect, test } from "bun:test"
import {
  createOpenAiSources,
  openAiRow,
  primaryOpenAi,
  type CodexLimits,
  type PrimaryOpenAi,
  type PrimaryOpenAiContext,
} from "../src/openai-row"
import type { OpenAiResult } from "../src/openai"
import type { ProviderRef } from "../src/types"

const provider: ProviderRef = { id: "openai", name: "OpenAI" }
const both: OpenAiResult = {
  ok: true,
  windows: {
    "5h": { remainingPercent: 80, resetsAt: 1 },
    weekly: { remainingPercent: 90, resetsAt: 2 },
  },
}
const weeklyOnly: OpenAiResult = {
  ok: true,
  windows: { weekly: { remainingPercent: 70, resetsAt: 3 } },
}

const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
})

function primary(result: OpenAiResult, accountId?: string): () => Promise<PrimaryOpenAi> {
  return async () => ({ result, accountId })
}

function codex(
  accountId: string,
  result: OpenAiResult,
  onFetch: () => void = () => {},
): () => CodexLimits {
  return () => ({
    accountId,
    fetch: async () => {
      onFetch()
      return result
    },
  })
}

describe("openAiRow", () => {
  test("does not read Codex when the active connection supplies both windows", async () => {
    let codexCalls = 0
    const row = await openAiRow(
      provider,
      "5h",
      primary(both, "acc_a"),
      () => {
        codexCalls++
        return {
          accountId: "acc_a",
          fetch: async () => both,
        }
      },
    )

    expect(codexCalls).toBe(0)
    expect(row).toEqual({
      id: "openai",
      name: "OpenAI",
      ok: true,
      remainingPercent: 80,
      resetsAt: 1,
      error: "",
      source: "opencode",
      identity: "acc_a",
    })
  })

  test("rejects a Codex fallback from a different account without fetching it", async () => {
    let fetched = false
    const row = await openAiRow(
      provider,
      "5h",
      primary({ ok: false, error: "network" }, "acc_a"),
      codex("acc_b", both, () => {
        fetched = true
      }),
    )

    expect(fetched).toBe(false)
    expect(row.ok).toBe(false)
    expect(row.error).toBe("network")
    expect(row.identity).toBe("acc_a")
    expect(row.sourceErrors).toEqual({ opencode: "network" })
  })

  test("uses Codex for the same account and labels the source", async () => {
    const row = await openAiRow(
      provider,
      "weekly",
      primary({ ok: false, error: "auth" }, "acc_a"),
      codex("acc_a", weeklyOnly),
    )

    expect(row).toEqual({
      id: "openai",
      name: "OpenAI (Codex)",
      ok: true,
      remainingPercent: 70,
      resetsAt: 3,
      error: "",
      source: "codex",
      identity: "acc_a",
    })
  })

  test("allows Codex when the active account cannot be read", async () => {
    const row = await openAiRow(
      provider,
      "weekly",
      primary({ ok: false, error: "not_connected" }),
      codex("acc_codex", weeklyOnly),
    )

    expect(row.ok).toBe(true)
    expect(row.identity).toBe("acc_codex")
  })
})

describe("createOpenAiSources", () => {
  test("shares one primary request per integration", async () => {
    let calls = 0
    const sources = createOpenAiSources(
      async () => {
        calls++
        return { result: both, accountId: "acc_a" }
      },
      () => undefined,
      async () => weeklyOnly,
    )

    await Promise.all([sources.primary("openai"), sources.primary("openai")])
    await sources.primary("other")
    expect(calls).toBe(2)
  })

  test("reads Codex once and shares one fetch across aliases", async () => {
    let reads = 0
    let fetches = 0
    const sources = createOpenAiSources(
      async () => ({ result: { ok: false, error: "auth" }, accountId: "acc_a" }),
      () => {
        reads++
        return { access: "token", accountId: "acc_a" }
      },
      async () => {
        fetches++
        return weeklyOnly
      },
    )

    const first = sources.codex()
    const second = sources.codex()
    await Promise.all([first!.fetch(), second!.fetch()])

    expect(reads).toBe(1)
    expect(fetches).toBe(1)
  })

  test("does not read Codex until it is requested", () => {
    let reads = 0
    createOpenAiSources(
      async () => ({ result: both, accountId: "acc_a" }),
      () => {
        reads++
        return { access: "token", accountId: "acc_a" }
      },
      async () => weeklyOnly,
    )
    expect(reads).toBe(0)
  })
})

function jwt(claims: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
  return `${encode({ alg: "none" })}.${encode(claims)}.signature`
}

function context(token: string): PrimaryOpenAiContext {
  return {
    integration: {
      connection: {
        active: async () => ({ type: "credential", status: { status: "connected" } }),
        resolve: async () => ({ type: "oauth", access: token }),
      },
    },
  }
}

describe("primaryOpenAi", () => {
  test("keeps the account id when the quota request fails", async () => {
    globalThis.fetch = (async () => new Response("{}", { status: 500 })) as unknown as typeof fetch
    const token = jwt({
      "https://api.openai.com/auth": { chatgpt_account_id: "acc_a" },
    })

    expect(await primaryOpenAi(context(token), "openai", undefined)).toEqual({
      accountId: "acc_a",
      result: { ok: false, error: "server_error" },
    })
  })
})
