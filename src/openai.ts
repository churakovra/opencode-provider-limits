import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { QuotaWindow } from "./types"

const USAGE_URL = "https://chatgpt.com/backend-api/wham/usage"
const TIMEOUT_MS = 10_000

/** `limit_window_seconds` values the ChatGPT usage endpoint reports. */
const SESSION_WINDOW_SECONDS = 18_000
const WEEKLY_WINDOW_SECONDS = 604_800

export type OpenAiLimit = {
  remainingPercent: number
  resetsAt: number
}

export type OpenAiWindows = Partial<Record<QuotaWindow, OpenAiLimit>>

export type OpenAiResult =
  | { ok: true; windows: OpenAiWindows }
  | { ok: false; error: string }

export type OpenAiSource = "opencode" | "codex"

/** Failure reasons by source, so cached values keep the supplying source's status. */
export type OpenAiFailures = Partial<Record<OpenAiSource, string>>

export type OpenAiOutcome =
  | {
      ok: true
      windows: OpenAiWindows
      sources: Partial<Record<QuotaWindow, OpenAiSource>>
      /** Reason a requested window is absent; `unsupported` only when the owning source succeeded without it. */
      missing: Partial<Record<QuotaWindow, string>>
      failures: OpenAiFailures
    }
  | { ok: false; error: string; failures: OpenAiFailures }

export type CodexAuth = {
  access: string
  accountId: string
}

function decodeBase64Url(input: string): string {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/")
  const pad = (4 - (normalized.length % 4)) % 4
  return Buffer.from(normalized + "=".repeat(pad), "base64").toString("utf8")
}

type Claims = {
  "https://api.openai.com/auth"?: {
    chatgpt_account_id?: string
    chatgpt_plan_type?: string
  }
  exp?: number
}

function claimsFromToken(token: string): Claims | undefined {
  try {
    const parts = token.split(".")
    if (parts.length !== 3) return undefined
    return JSON.parse(decodeBase64Url(parts[1])) as Claims
  } catch {
    return undefined
  }
}

export function accountIdFromToken(token: string): string | undefined {
  return claimsFromToken(token)?.["https://api.openai.com/auth"]?.chatgpt_account_id
}

type RawWindow = {
  used_percent: number
  limit_window_seconds?: number
  reset_after_seconds?: number
  reset_at?: number
}

function isWindow(value: unknown): value is RawWindow {
  if (typeof value !== "object" || value === null) return false
  const window = value as Record<string, unknown>
  return (
    typeof window.used_percent === "number" &&
    (typeof window.reset_after_seconds === "number" || typeof window.reset_at === "number")
  )
}

/**
 * A window's duration decides what it is. OpenAI has moved the weekly window
 * into `primary_window`, so position is only the fallback when the duration is
 * missing or unfamiliar.
 */
function windowKind(window: RawWindow, fallback: QuotaWindow): QuotaWindow {
  if (window.limit_window_seconds === SESSION_WINDOW_SECONDS) return "5h"
  if (window.limit_window_seconds === WEEKLY_WINDOW_SECONDS) return "weekly"
  return fallback
}

function toLimit(window: RawWindow): OpenAiLimit {
  const resetsAt =
    typeof window.reset_at === "number" && window.reset_at > 0
      ? window.reset_at * 1000
      : Date.now() + Math.max(0, window.reset_after_seconds ?? 0) * 1000
  return {
    remainingPercent: Math.min(100, Math.max(0, Math.round(100 - window.used_percent))),
    resetsAt,
  }
}

function requestSignal(signal: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

export async function fetchOpenAiLimits(
  access: string,
  accountId: string,
  signal?: AbortSignal,
): Promise<OpenAiResult> {
  let response: Response
  try {
    response = await fetch(USAGE_URL, {
      headers: {
        Authorization: `Bearer ${access}`,
        "ChatGPT-Account-Id": accountId,
      },
      signal: requestSignal(signal),
    })
  } catch {
    return { ok: false, error: "network" }
  }

  if (response.status === 401 || response.status === 403) return { ok: false, error: "auth" }
  if (response.status === 429) return { ok: false, error: "rate_limited" }
  if (!response.ok) return { ok: false, error: "server_error" }

  let body: { rate_limit?: { primary_window?: unknown; secondary_window?: unknown } }
  try {
    body = (await response.json()) as typeof body
  } catch (error) {
    // Headers arrived, but the body did not. Keep this transient so an
    // interrupted read does not discard the last good quota.
    if (!(error instanceof SyntaxError)) return { ok: false, error: "network" }
    return { ok: false, error: "invalid_response" }
  }

  const windows: OpenAiWindows = {}
  const primary = body?.rate_limit?.primary_window
  if (isWindow(primary)) windows[windowKind(primary, "5h")] = toLimit(primary)

  const secondary = body?.rate_limit?.secondary_window
  if (isWindow(secondary)) {
    const kind = windowKind(secondary, "weekly")
    windows[kind] ??= toLimit(secondary)
  }

  if (Object.keys(windows).length === 0) return { ok: false, error: "invalid_response" }
  return { ok: true, windows }
}

/**
 * The OpenCode OpenAI credential is an API-audience OAuth token that the
 * ChatGPT quota endpoint rejects. The active connection stays authoritative,
 * and the Codex CLI token fills only the windows the active connection lacks.
 * Each window keeps the source that supplied it.
 */
export function chooseOpenAi(primary: OpenAiResult, codex: OpenAiResult | undefined): OpenAiOutcome {
  const failures: OpenAiFailures = {}
  if (!primary.ok) failures.opencode = primary.error
  if (codex && !codex.ok) failures.codex = codex.error

  if (!primary.ok && !codex?.ok) return { ok: false, error: primary.error, failures }

  const windows: OpenAiWindows = {}
  const sources: Partial<Record<QuotaWindow, OpenAiSource>> = {}
  const missing: Partial<Record<QuotaWindow, string>> = {}
  for (const window of ["5h", "weekly"] as const) {
    const owned = primary.ok ? primary.windows[window] : undefined
    if (owned) {
      windows[window] = owned
      sources[window] = "opencode"
      continue
    }
    const fallback = codex?.ok ? codex.windows[window] : undefined
    if (fallback) {
      windows[window] = fallback
      sources[window] = "codex"
      continue
    }
    // A failed owning source keeps its reason (possibly transient); a success
    // without the window is authoritative and means the provider lacks it.
    missing[window] = primary.ok ? "unsupported" : primary.error
  }

  if (Object.keys(windows).length === 0) {
    return { ok: false, error: primary.ok ? "unsupported" : primary.error, failures }
  }
  return { ok: true, windows, sources, missing, failures }
}

/**
 * Codex may only fill windows for the same ChatGPT account the active
 * connection belongs to. An unknown account is allowed because the documented
 * fallback also covers unavailable OpenCode credentials.
 */
export function sameOpenAiAccount(primary?: string, codex?: string): boolean {
  return !primary || !codex || primary === codex
}

/** The Codex suffix belongs to the window that Codex actually supplied. */
function openAiWindowName(
  name: string,
  outcome: OpenAiOutcome,
  window: QuotaWindow,
): string {
  return outcome.ok && outcome.sources[window] === "codex" ? `${name} (Codex)` : name
}

export type OpenAiWindowSelection =
  | { ok: true; name: string; limit: OpenAiLimit; source: OpenAiSource }
  | { ok: false; error: string; failures: OpenAiFailures }

/**
 * The row value for one window, including the reason it is missing. A transient
 * owning-source error stays transient so the panel can keep its last good value.
 */
export function selectOpenAiWindow(
  name: string,
  outcome: OpenAiOutcome,
  window: QuotaWindow,
): OpenAiWindowSelection {
  if (!outcome.ok) return { ok: false, error: outcome.error, failures: outcome.failures }
  const limit = outcome.windows[window]
  if (!limit) {
    return {
      ok: false,
      error: outcome.missing[window] ?? "unsupported",
      failures: outcome.failures,
    }
  }
  return {
    ok: true,
    name: openAiWindowName(name, outcome, window),
    limit,
    source: outcome.sources[window]!,
  }
}

export function codexAuthPath(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): string {
  return join(env.CODEX_HOME || join(home, ".codex"), "auth.json")
}

/** Reads the token written by the Codex CLI, which carries the ChatGPT account id. */
export function readCodexAuth(path = codexAuthPath()): CodexAuth | undefined {
  try {
    const raw = readFileSync(path, "utf8")
    const file = JSON.parse(raw) as {
      tokens?: { access_token?: string; account_id?: string }
    }
    const access = file.tokens?.access_token
    if (!access) return undefined

    const claims = claimsFromToken(access)
    if (claims?.exp && claims.exp * 1000 < Date.now()) return undefined

    const accountId =
      file.tokens?.account_id ??
      claims?.["https://api.openai.com/auth"]?.chatgpt_account_id
    if (!accountId) return undefined

    return { access, accountId }
  } catch {
    return undefined
  }
}
