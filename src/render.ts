import type { Row } from "./types"

export type UiRow = Row & { stale: boolean }

/** Errors worth keeping the last good value for; terminal errors replace the row instead. */
const TRANSIENT = new Set(["network", "server_error", "rate_limited", "unavailable"])

export function mergeRows(previous: readonly UiRow[], next: readonly Row[]): UiRow[] {
  const last = new Map(previous.map((row) => [row.id, row]))
  const merged = next.map((row) => {
    if (row.ok) return { ...row, stale: false }
    const good = last.get(row.id)
    if (!good?.ok) return { ...row, stale: false }

    // When a source reports per-source failures, a missing entry means that
    // source succeeded without this window; it must not keep an old value.
    const failure =
      row.sourceErrors !== undefined && good.source !== undefined
        ? (row.sourceErrors[good.source] ?? "unsupported")
        : row.error
    const identityChanged =
      good.identity !== undefined &&
      row.identity !== undefined &&
      good.identity !== row.identity
    if (!identityChanged && TRANSIENT.has(failure)) return { ...good, stale: true }
    return { ...row, stale: false }
  })

  // Availability grouping happens after stale merging so a restored value is
  // still shown above rows that only carry an error.
  return [...merged.filter((row) => row.ok), ...merged.filter((row) => !row.ok)]
}

export function formatCountdown(resetsAt: number, now = Date.now()): string {
  const seconds = Math.floor((resetsAt - now) / 1000)
  if (seconds <= 0) return "now"
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${minutes}m`
  if (minutes > 0) return `${minutes}m`
  return "<1m"
}

const ERROR_TEXT: Record<string, string> = {
  not_connected: "not connected",
  unsupported_auth: "OAuth sign-in required",
  no_credential: "no credential",
  invalid_token: "credential needs refresh",
  auth: "sign in again",
  rate_limited: "rate limited",
  network: "network error",
  invalid_response: "unexpected response",
  server_error: "server error",
  unavailable: "unavailable",
  unsupported: "limits not available",
}

/** Width of the right-aligned reset-time column. */
export const TIME_COLUMN = 8

/**
 * Columns left for the label. Rows without a countdown do not reserve the time
 * column, so their provider name gets the space instead.
 */
export function roomFor(width: number | undefined, hasTime: boolean): number | undefined {
  if (width === undefined) return undefined
  return Math.max(0, width - (hasTime ? TIME_COLUMN + 1 : 1))
}

/** Used until the sidebar reports its width. */
const FALLBACK_NAME_MAX = 18

export function truncateName(name: string, max: number): string {
  if (max <= 0) return ""
  if (name.length <= max) return name
  if (max <= 3) return name.slice(0, max)
  return `${name.slice(0, max - 3)}...`
}

/**
 * Row text with the name shortened to fit `room` columns, keeping the value
 * (and stale marker) readable. `room` is undefined until the sidebar reports
 * its width; a measured zero means no name column is left. Column widths use
 * UTF-16 code units, assuming the ASCII provider names OpenCode reports.
 */
export function labelText(row: UiRow, room?: number): string {
  const suffix = row.ok
    ? `: ${row.remainingPercent}% left${row.stale ? " · stale" : ""}`
    : `: ${ERROR_TEXT[row.error] ?? "unavailable"}`
  const max = room === undefined ? FALLBACK_NAME_MAX : Math.max(0, room - suffix.length)
  return `${truncateName(row.name, max)}${suffix}`
}

/** Countdown shown in the right column; empty when there is no value to show. */
export function timeText(row: UiRow, now = Date.now()): string {
  return !row.stale && row.ok && row.resetsAt > 0 ? formatCountdown(row.resetsAt, now) : ""
}

/**
 * Rows shown in the panel. Filtering keeps quota values (including 0% and
 * stale last-good values) and drops rows that only carry a reason they cannot
 * show one.
 */
export function visibleRows(rows: readonly UiRow[], onlyAvailable: boolean): UiRow[] {
  return onlyAvailable ? rows.filter((row) => row.ok) : [...rows]
}

/**
 * Header suffix shown while the panel is folded. `count` is undefined until the
 * first snapshot arrives; an unavailable discovery result still counts as one
 * visible row.
 */
export function foldedCount(count?: number): string {
  return count === undefined ? "" : `(${count})`
}
