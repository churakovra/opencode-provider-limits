import {
  accountIdFromToken,
  chooseOpenAi,
  fetchOpenAiLimits,
  sameOpenAiAccount,
  selectOpenAiWindow,
  type CodexAuth,
  type OpenAiFailures,
  type OpenAiLimit,
  type OpenAiResult,
  type OpenAiSource,
} from "./openai"
import { openaiIntegration, providerFailure } from "./providers"
import type { ProviderRef as Ref, QuotaWindow, Row } from "./types"

export type PrimaryOpenAi = {
  result: OpenAiResult
  accountId?: string
}

export type CodexLimits = {
  accountId: string
  fetch: () => Promise<OpenAiResult>
}

type ConnectionLike = {
  type: string
  status?: { status: string }
}

type CredentialLike = {
  type: string
  access?: string
}

export type PrimaryOpenAiContext = {
  integration: {
    connection: {
      active(integrationID: string): Promise<ConnectionLike | undefined>
      resolve(connection: ConnectionLike): Promise<CredentialLike | undefined>
    }
  }
}

export type OpenAiSources = {
  primary: (integrationID: string) => Promise<PrimaryOpenAi>
  codex: () => CodexLimits | undefined
}

/**
 * Snapshot-scoped sharing: one primary request per integration, one Codex auth
 * read, and one Codex request shared by every provider alias that needs it.
 */
export function createOpenAiSources(
  fetchPrimary: (integrationID: string) => Promise<PrimaryOpenAi>,
  readAuth: () => CodexAuth | undefined,
  fetchCodex: (auth: CodexAuth) => Promise<OpenAiResult>,
): OpenAiSources {
  const primaryPending = new Map<string, Promise<PrimaryOpenAi>>()
  let codexRead = false
  let codex: CodexAuth | undefined
  let codexPending: Promise<OpenAiResult> | undefined

  return {
    primary(integrationID) {
      let pending = primaryPending.get(integrationID)
      if (!pending) {
        pending = fetchPrimary(integrationID)
        primaryPending.set(integrationID, pending)
      }
      return pending
    },
    codex() {
      if (!codexRead) {
        codex = readAuth()
        codexRead = true
      }
      if (!codex) return undefined
      const auth = codex
      return {
        accountId: auth.accountId,
        fetch: () => {
          codexPending ??= fetchCodex(auth)
          return codexPending
        },
      }
    },
  }
}

function success(
  provider: Ref,
  name: string,
  limit: OpenAiLimit,
  source: OpenAiSource,
  identity?: string,
): Row {
  const row: Row = {
    id: provider.id,
    name,
    ok: true,
    remainingPercent: limit.remainingPercent,
    resetsAt: limit.resetsAt,
    error: "",
    source,
  }
  if (identity !== undefined) row.identity = identity
  return row
}

function openAiFailure(
  provider: Ref,
  error: string,
  failures: OpenAiFailures,
  identity?: string,
): Row {
  const row = providerFailure(provider, error)
  row.sourceErrors = failures
  if (identity !== undefined) row.identity = identity
  return row
}

export async function primaryOpenAi(
  ctx: PrimaryOpenAiContext,
  integrationID: string,
  signal: AbortSignal | undefined,
): Promise<PrimaryOpenAi> {
  const connection = await ctx.integration.connection.active(integrationID)
  if (!connection) return { result: { ok: false, error: "not_connected" } }
  if (connection.type !== "credential") {
    return { result: { ok: false, error: "unsupported_auth" } }
  }
  if (connection.status?.status === "needs_auth") {
    return { result: { ok: false, error: "auth" } }
  }

  const credential = await ctx.integration.connection.resolve(connection)
  if (!credential) return { result: { ok: false, error: "no_credential" } }
  if (credential.type !== "oauth" || !credential.access) {
    return { result: { ok: false, error: "unsupported_auth" } }
  }

  const accountId = accountIdFromToken(credential.access)
  if (!accountId) return { result: { ok: false, error: "invalid_token" } }

  // Keep the account id on failures too: the Codex fallback must still prove
  // that it belongs to the same account before it may supply a window.
  return { result: await fetchOpenAiLimits(credential.access, accountId, signal), accountId }
}

export async function openAiRow(
  provider: Ref,
  window: QuotaWindow,
  primaryLimits: (integrationID: string) => Promise<PrimaryOpenAi>,
  codexLimits: () => CodexLimits | undefined,
): Promise<Row> {
  const primary = await primaryLimits(openaiIntegration(provider))

  // The active connection usually carries both windows; only ask Codex when it
  // lacks one, and share that request across providers in the same snapshot.
  const needsCodex =
    !primary.result.ok || !primary.result.windows["5h"] || !primary.result.windows.weekly
  const fallback = needsCodex ? codexLimits() : undefined
  const codexResult =
    fallback && sameOpenAiAccount(primary.accountId, fallback.accountId)
      ? await fallback.fetch()
      : undefined
  const identity = primary.accountId ?? fallback?.accountId

  const outcome = chooseOpenAi(primary.result, codexResult)
  if (!outcome.ok) return openAiFailure(provider, outcome.error, outcome.failures, identity)

  const selected = selectOpenAiWindow(provider.name, outcome, window)
  if (!selected.ok) {
    return openAiFailure(provider, selected.error, selected.failures, identity)
  }
  return success(
    provider,
    selected.name,
    selected.limit,
    selected.source,
    selected.source === "opencode" ? primary.accountId : fallback?.accountId,
  )
}
