import type { ProviderRef, Row } from "./types"

/** Providers with a quota reader. Discovery decides which of these actually appear. */
export type QuotaKind = "openai" | "opencode-go"

/**
 * Maps a discovered provider to the quota reader that understands it. OpenCode
 * metadata (`integrationID`, `canonical`) is preferred; the provider ID is the
 * fallback for providers that do not carry that metadata.
 */
export function quotaKind(provider: ProviderRef): QuotaKind | undefined {
  if (
    provider.integrationID === "openai" ||
    provider.canonical === "openai" ||
    provider.id === "openai"
  ) {
    return "openai"
  }
  if (provider.id === "opencode-go") return "opencode-go"
  return undefined
}

/** Providers whose allowance comes from the ChatGPT quota endpoint. */
export function openaiProviders(providers: readonly ProviderRef[]): ProviderRef[] {
  return providers.filter((provider) => quotaKind(provider) === "openai")
}

/**
 * The integration that holds the OpenAI credential. A provider matched by its
 * canonical ID or plain ID still belongs to the `openai` integration.
 */
export function openaiIntegration(provider: ProviderRef): string {
  return provider.integrationID ?? "openai"
}

/** The discovered provider that owns the OpenCode Go allowance, if any. */
export function selectGoProvider(providers: readonly ProviderRef[]): ProviderRef | undefined {
  return providers.find((provider) => quotaKind(provider) === "opencode-go")
}

/** A row that carries only a reason no quota can be shown. */
export function providerFailure(provider: ProviderRef, error: string): Row {
  return {
    id: provider.id,
    name: provider.name,
    ok: false,
    remainingPercent: 0,
    resetsAt: 0,
    error,
  }
}

export function unsupportedRow(provider: ProviderRef): Row {
  return providerFailure(provider, "unsupported")
}

/** The row shown when provider discovery itself fails. */
export function discoveryFailure(): Row {
  return {
    id: "providers",
    name: "Providers",
    ok: false,
    remainingPercent: 0,
    resetsAt: 0,
    error: "unavailable",
  }
}

/**
 * One row per discovered provider. Providers with quota data come first, then
 * unavailable ones; discovery order is preserved inside each group. Quota rows
 * are looked up by provider ID, so removed providers disappear and quota
 * failures stay tied to the provider they came from. Last-good-value retention
 * happens later in `mergeRows`.
 */
export function buildRows(
  providers: readonly ProviderRef[],
  quota: readonly Row[],
  go?: Row,
): Row[] {
  const byId = new Map(quota.map((row) => [row.id, row]))
  const rows = providers.map((provider) => {
    const row = byId.get(provider.id)
    if (row) return row
    if (go && provider.id === go.id) return go
    return unsupportedRow(provider)
  })
  return [...rows.filter((row) => row.ok), ...rows.filter((row) => !row.ok)]
}
