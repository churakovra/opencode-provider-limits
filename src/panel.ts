import { discoveryFailure } from "./providers"
import { mergeRows, type UiRow } from "./render"
import type { QuotaWindow, Row } from "./types"

export type PanelState = {
  rows: Record<QuotaWindow, UiRow[]>
  loaded: Record<QuotaWindow, boolean>
}

/** A snapshot either produced rows, or refresh failed and the last good rows stay. */
export type FetchResult = { ok: true; rows: Row[] } | { ok: false }

export function initialPanelState(): PanelState {
  return {
    rows: { "5h": [], weekly: [] },
    loaded: { "5h": false, weekly: false },
  }
}

/**
 * Stores a refresh result under the window that requested it. Another window's
 * cache is never touched, so a late response cannot replace the visible window.
 * A failed refresh keeps last good values for that window and marks them stale.
 */
export function applyResult(
  state: PanelState,
  window: QuotaWindow,
  result: FetchResult,
): PanelState {
  const previous = state.rows[window]
  const rows = result.ok
    ? mergeRows(previous, result.rows)
    : previous.length > 0
      ? previous.map((row) => (row.ok ? { ...row, stale: true } : row))
      : mergeRows([], [discoveryFailure()])

  return {
    rows: { ...state.rows, [window]: rows },
    loaded: { ...state.loaded, [window]: true },
  }
}

/** Marks a window in flight; returns false when it already has a refresh running. */
export function beginRefresh(busy: Set<QuotaWindow>, window: QuotaWindow): boolean {
  if (busy.has(window)) return false
  busy.add(window)
  return true
}

export function endRefresh(busy: Set<QuotaWindow>, window: QuotaWindow): void {
  busy.delete(window)
}

export type WindowResult = {
  window: QuotaWindow
  result: FetchResult
}

/**
 * Reads the selected window once, fetches it, and returns the window with the
 * result. The captured window is what callers store the result under, so a
 * switch during the request cannot redirect a late response to another window.
 * The timeout and the optional parent signal abort the underlying request.
 * Returns undefined when that window is already refreshing.
 */
export async function loadWindow(
  selected: () => QuotaWindow,
  busy: Set<QuotaWindow>,
  fetchRows: (window: QuotaWindow, signal: AbortSignal) => Promise<FetchResult>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<WindowResult | undefined> {
  const window = selected()
  if (!beginRefresh(busy, window)) return undefined

  const controller = new AbortController()
  const abort = () => controller.abort()
  if (signal?.aborted) controller.abort()
  else signal?.addEventListener("abort", abort, { once: true })

  try {
    return {
      window,
      result: await withTimeout(fetchRows(window, controller.signal), timeoutMs, abort),
    }
  } catch {
    return { window, result: { ok: false } }
  } finally {
    signal?.removeEventListener("abort", abort)
    endRefresh(busy, window)
  }
}

/**
 * Rejects when a refresh does not settle, so an in-flight marker cannot stick
 * forever. `onTimeout` cancels the underlying request instead of only dropping
 * the waiting wrapper.
 */
export async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  onTimeout?: () => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout?.()
      reject(new Error("timeout"))
    }, ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}
