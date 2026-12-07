import { providerFailure } from "./providers"
import type { ProviderRef, QuotaWindow, Row } from "./types"

export type GoMeter = {
  percent: number
  resetsAt: number
}

export type GoLimits = {
  data: {
    go?: {
      rolling?: GoMeter
      weekly?: GoMeter
      monthly?: GoMeter
    }
  } | null
}

const GO_FIELD: Record<QuotaWindow, "rolling" | "weekly"> = {
  "5h": "rolling",
  weekly: "weekly",
}

/**
 * The meter for the requested window, or undefined when the response does not
 * carry it. Another window is never substituted.
 */
export function goMeter(limits: GoLimits, window: QuotaWindow): GoMeter | undefined {
  const meter = limits.data?.go?.[GO_FIELD[window]]
  if (!meter || typeof meter.percent !== "number" || typeof meter.resetsAt !== "number") {
    return undefined
  }
  return meter
}

export function goRemainingPercent(meter: GoMeter): number {
  return Math.min(100, Math.max(0, Math.round(100 - meter.percent)))
}

export function classifyGoError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  const status = /UnexpectedStatus: (\d+)/.exec(message)?.[1]
  if (status === "401" || status === "403") return "auth"
  if (status === "404") return "not_connected"
  return "unavailable"
}

/**
 * One OpenCode Go row for the requested window. A missing window is reported as
 * `unsupported`, never filled from another window.
 */
export async function goRow(
  fetchLimits: (signal: AbortSignal) => Promise<GoLimits>,
  provider: ProviderRef,
  window: QuotaWindow,
  signal?: AbortSignal,
): Promise<Row> {
  try {
    const response = await fetchLimits(signal ?? new AbortController().signal)
    if (!response.data) return providerFailure(provider, "not_connected")

    const meter = goMeter(response, window)
    if (!meter) return providerFailure(provider, "unsupported")

    return {
      id: provider.id,
      name: provider.name,
      ok: true,
      remainingPercent: goRemainingPercent(meter),
      resetsAt: meter.resetsAt,
      error: "",
      source: "go",
    }
  } catch (error) {
    return providerFailure(provider, classifyGoError(error))
  }
}
