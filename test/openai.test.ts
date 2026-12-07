import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  accountIdFromToken,
  chooseOpenAi,
  codexAuthPath,
  fetchOpenAiLimits,
  readCodexAuth,
  sameOpenAiAccount,
  selectOpenAiWindow,
  type OpenAiResult,
} from "../src/openai"

function base64(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url")
}

function jwt(claims: Record<string, unknown>): string {
  return `${base64({ alg: "none" })}.${base64(claims)}.signature`
}

const realFetch = globalThis.fetch
const authDirs: string[] = []

afterEach(() => {
  globalThis.fetch = realFetch
  for (const dir of authDirs) rmSync(dir, { recursive: true, force: true })
  authDirs.length = 0
})

function respond(status: number, body: string): void {
  globalThis.fetch = (async () => new Response(body, { status })) as unknown as typeof fetch
}

function respondJson(status: number, body: unknown): void {
  respond(status, JSON.stringify(body))
}

const SESSION_SECONDS = 18_000
const WEEKLY_SECONDS = 604_800

function window(usedPercent: number, limitSeconds: number) {
  return {
    used_percent: usedPercent,
    limit_window_seconds: limitSeconds,
    reset_after_seconds: 3600,
  }
}

const USAGE = (sessionUsed: number, weeklyUsed = 0) => ({
  rate_limit: {
    primary_window: window(sessionUsed, SESSION_SECONDS),
    secondary_window: window(weeklyUsed, WEEKLY_SECONDS),
  },
})

describe("accountIdFromToken", () => {
  test("reads the chatgpt account id claim", () => {
    const token = jwt({
      "https://api.openai.com/auth": { chatgpt_account_id: "acc_123" },
    })
    expect(accountIdFromToken(token)).toBe("acc_123")
  })

  test("returns undefined without the claim", () => {
    expect(accountIdFromToken(jwt({ sub: "user" }))).toBeUndefined()
  })

  test("returns undefined for a malformed token", () => {
    expect(accountIdFromToken("not-a-jwt")).toBeUndefined()
  })
})

describe("fetchOpenAiLimits", () => {
  const cases: Array<[number, number]> = [
    [0, 100],
    [50, 50],
    [100, 0],
    [120, 0],
    [-20, 100],
  ]

  for (const [used, left] of cases) {
    test(`maps ${used}% used to ${left}% left`, async () => {
      respondJson(200, USAGE(used))
      const result = await fetchOpenAiLimits("token", "acc")
      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.windows["5h"]?.remainingPercent).toBe(left)
        expect(result.windows["5h"]?.resetsAt).toBeGreaterThan(Date.now())
      }
    })
  }

  test("sends the quota request to the expected endpoint with account headers", async () => {
    let url: string | URL | Request | undefined
    let options: RequestInit | undefined
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      url = input
      options = init
      return new Response(JSON.stringify(USAGE(0)), { status: 200 })
    }) as unknown as typeof fetch

    await fetchOpenAiLimits("synthetic-token", "acc_123")

    expect(String(url)).toBe("https://chatgpt.com/backend-api/wham/usage")
    expect(options?.headers).toEqual({
      Authorization: "Bearer synthetic-token",
      "ChatGPT-Account-Id": "acc_123",
    })
  })

  test("reads both the 5h and the weekly window", async () => {
    respondJson(200, USAGE(22, 4))
    const result = await fetchOpenAiLimits("token", "acc")
    expect(result).toEqual({
      ok: true,
      windows: {
        "5h": { remainingPercent: 78, resetsAt: expect.any(Number) },
        weekly: { remainingPercent: 96, resetsAt: expect.any(Number) },
      },
    })
  })

  test("classifies a window by its duration, not its position", async () => {
    respondJson(200, {
      rate_limit: {
        primary_window: window(22, WEEKLY_SECONDS),
        secondary_window: null,
      },
    })
    const result = await fetchOpenAiLimits("token", "acc")
    expect(result).toEqual({
      ok: true,
      windows: {
        weekly: { remainingPercent: 78, resetsAt: expect.any(Number) },
      },
    })
  })

  test("falls back to position when the duration is missing", async () => {
    respondJson(200, {
      rate_limit: {
        primary_window: { used_percent: 10, reset_after_seconds: 60 },
        secondary_window: { used_percent: 20, reset_after_seconds: 60 },
      },
    })
    const result = await fetchOpenAiLimits("token", "acc")
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.windows["5h"]?.remainingPercent).toBe(90)
      expect(result.windows.weekly?.remainingPercent).toBe(80)
    }
  })

  test("does not substitute a missing window", async () => {
    respondJson(200, {
      rate_limit: {
        primary_window: window(22, SESSION_SECONDS),
        secondary_window: null,
      },
    })
    const result = await fetchOpenAiLimits("token", "acc")
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.windows.weekly).toBeUndefined()
  })

  test("prefers reset_at seconds over reset_after_seconds", async () => {
    respondJson(200, {
      rate_limit: {
        primary_window: {
          used_percent: 5,
          limit_window_seconds: SESSION_SECONDS,
          reset_after_seconds: 60,
          reset_at: 1_800_000_000,
        },
      },
    })
    const result = await fetchOpenAiLimits("token", "acc")
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.windows["5h"]?.resetsAt).toBe(1_800_000_000_000)
  })

  test("maps HTTP statuses to errors", async () => {
    const cases: Array<[number, string]> = [
      [401, "auth"],
      [403, "auth"],
      [429, "rate_limited"],
      [500, "server_error"],
    ]
    for (const [status, error] of cases) {
      respondJson(status, {})
      const result = await fetchOpenAiLimits("token", "acc")
      expect(result).toEqual({ ok: false, error })
    }
  })

  test("reports a malformed body as invalid_response", async () => {
    respond(200, "not json")
    expect(await fetchOpenAiLimits("token", "acc")).toEqual({
      ok: false,
      error: "invalid_response",
    })

    respondJson(200, { rate_limit: {} })
    expect(await fetchOpenAiLimits("token", "acc")).toEqual({
      ok: false,
      error: "invalid_response",
    })
  })

  test("reports a thrown fetch as network", async () => {
    globalThis.fetch = (async () => {
      throw new TypeError("failed to fetch")
    }) as unknown as typeof fetch
    expect(await fetchOpenAiLimits("token", "acc")).toEqual({
      ok: false,
      error: "network",
    })
  })

  test("keeps an interrupted response body transient", async () => {
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new TypeError("connection reset"))
          },
        }),
        { status: 200 },
      )) as unknown as typeof fetch
    expect(await fetchOpenAiLimits("token", "acc")).toEqual({
      ok: false,
      error: "network",
    })
  })
})

describe("chooseOpenAi", () => {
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
  const sessionOnly: OpenAiResult = {
    ok: true,
    windows: { "5h": { remainingPercent: 60, resetsAt: 4 } },
  }
  const auth: OpenAiResult = { ok: false, error: "auth" }
  const network: OpenAiResult = { ok: false, error: "network" }

  test("prefers the active connection", () => {
    expect(chooseOpenAi(both, both)).toEqual({
      ok: true,
      windows: {
        "5h": { remainingPercent: 80, resetsAt: 1 },
        weekly: { remainingPercent: 90, resetsAt: 2 },
      },
      sources: { "5h": "opencode", weekly: "opencode" },
      missing: {},
      failures: {},
    })
  })

  test("fills only the windows the active connection lacks", () => {
    expect(chooseOpenAi(weeklyOnly, sessionOnly)).toEqual({
      ok: true,
      windows: {
        "5h": { remainingPercent: 60, resetsAt: 4 },
        weekly: { remainingPercent: 70, resetsAt: 3 },
      },
      sources: { "5h": "codex", weekly: "opencode" },
      missing: {},
      failures: {},
    })
  })

  test("falls back to Codex and labels the source", () => {
    expect(chooseOpenAi(auth, both)).toEqual({
      ok: true,
      windows: {
        "5h": { remainingPercent: 80, resetsAt: 1 },
        weekly: { remainingPercent: 90, resetsAt: 2 },
      },
      sources: { "5h": "codex", weekly: "codex" },
      missing: {},
      failures: { opencode: "auth" },
    })
  })

  test("keeps a transient reason for a window neither source supplied", () => {
    expect(chooseOpenAi(network, weeklyOnly)).toEqual({
      ok: true,
      windows: { weekly: { remainingPercent: 70, resetsAt: 3 } },
      sources: { weekly: "codex" },
      missing: { "5h": "network" },
      failures: { opencode: "network" },
    })
  })

  test("marks a window missing when the active connection succeeds without it", () => {
    expect(chooseOpenAi(weeklyOnly, undefined)).toEqual({
      ok: true,
      windows: { weekly: { remainingPercent: 70, resetsAt: 3 } },
      sources: { weekly: "opencode" },
      missing: { "5h": "unsupported" },
      failures: {},
    })
  })

  test("surfaces the active connection's error when both fail", () => {
    expect(chooseOpenAi(auth, network)).toEqual({
      ok: false,
      error: "auth",
      failures: { opencode: "auth", codex: "network" },
    })
  })

  test("surfaces the active connection's error without a Codex login", () => {
    expect(chooseOpenAi(auth, undefined)).toEqual({
      ok: false,
      error: "auth",
      failures: { opencode: "auth" },
    })
  })

  test("reports unsupported when neither source has a window", () => {
    expect(chooseOpenAi({ ok: true, windows: {} }, undefined)).toEqual({
      ok: false,
      error: "unsupported",
      failures: {},
    })
  })
})

describe("sameOpenAiAccount", () => {
  test("allows an unknown account because credentials may be unavailable", () => {
    expect(sameOpenAiAccount(undefined, "acc_codex")).toBe(true)
    expect(sameOpenAiAccount("acc_openai", undefined)).toBe(true)
  })

  test("requires matching known accounts", () => {
    expect(sameOpenAiAccount("acc_same", "acc_same")).toBe(true)
    expect(sameOpenAiAccount("acc_openai", "acc_codex")).toBe(false)
  })
})

describe("selectOpenAiWindow", () => {
  const mixed = chooseOpenAi(
    { ok: true, windows: { weekly: { remainingPercent: 70, resetsAt: 3 } } },
    { ok: true, windows: { "5h": { remainingPercent: 60, resetsAt: 4 } } },
  )
  const owned = chooseOpenAi(
    { ok: true, windows: { "5h": { remainingPercent: 80, resetsAt: 1 } } },
    undefined,
  )

  test("labels only the window Codex supplied", () => {
    expect(selectOpenAiWindow("OpenAI", mixed, "5h")).toEqual({
      ok: true,
      name: "OpenAI (Codex)",
      limit: { remainingPercent: 60, resetsAt: 4 },
      source: "codex",
    })
    expect(selectOpenAiWindow("OpenAI", mixed, "weekly")).toEqual({
      ok: true,
      name: "OpenAI",
      limit: { remainingPercent: 70, resetsAt: 3 },
      source: "opencode",
    })
  })

  test("keeps a transient reason when the window is missing", () => {
    const outcome = chooseOpenAi(
      { ok: false, error: "network" },
      { ok: true, windows: { weekly: { remainingPercent: 70, resetsAt: 3 } } },
    )
    expect(selectOpenAiWindow("OpenAI", outcome, "5h")).toEqual({
      ok: false,
      error: "network",
      failures: { opencode: "network" },
    })
  })

  test("reports a window the owning connection lacks as unsupported", () => {
    expect(selectOpenAiWindow("OpenAI", owned, "weekly")).toEqual({
      ok: false,
      error: "unsupported",
      failures: {},
    })
  })
})

describe("readCodexAuth", () => {
  test("honours CODEX_HOME", () => {
    expect(codexAuthPath({ CODEX_HOME: "/codex" }, "/home/me")).toBe("/codex/auth.json")
    expect(codexAuthPath({}, "/home/me")).toBe("/home/me/.codex/auth.json")
  })

  function authFile(tokens: Record<string, unknown>): string {
    const dir = mkdtempSync(join(tmpdir(), "provider-limits-"))
    authDirs.push(dir)
    const path = join(dir, "auth.json")
    writeFileSync(path, JSON.stringify({ tokens }))
    return path
  }

  test("reads a valid token and account", () => {
    const access = jwt({ exp: Math.floor(Date.now() / 1000) + 600 })
    const path = authFile({ access_token: access, account_id: "acc_1" })
    expect(readCodexAuth(path)).toEqual({ access, accountId: "acc_1" })
  })

  test("rejects an expired token", () => {
    const access = jwt({ exp: Math.floor(Date.now() / 1000) - 60 })
    expect(readCodexAuth(authFile({ access_token: access, account_id: "acc_1" }))).toBeUndefined()
  })

  test("falls back to the token's account claim", () => {
    const access = jwt({
      exp: Math.floor(Date.now() / 1000) + 600,
      "https://api.openai.com/auth": { chatgpt_account_id: "acc_2" },
    })
    expect(readCodexAuth(authFile({ access_token: access }))?.accountId).toBe("acc_2")
  })

  test("returns undefined for a missing file", () => {
    expect(readCodexAuth("/definitely/missing/auth.json")).toBeUndefined()
  })
})
