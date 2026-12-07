import { describe, expect, test } from "bun:test"
import {
  applyResult,
  beginRefresh,
  endRefresh,
  initialPanelState,
  loadWindow,
  withTimeout,
  type PanelState,
} from "../src/panel"
import type { QuotaWindow, Row } from "../src/types"

function row(id: string, percent: number): Row {
  return { id, name: id, ok: true, remainingPercent: percent, resetsAt: 0, error: "" }
}

function state(): PanelState {
  return {
    rows: {
      "5h": [{ ...row("openai-5h", 70), stale: false }],
      weekly: [{ ...row("openai-weekly", 90), stale: false }],
    },
    loaded: { "5h": true, weekly: true },
  }
}

describe("applyResult", () => {
  test("merges a result into the window that requested it", () => {
    const next = applyResult(state(), "weekly", { ok: true, rows: [row("openai-weekly", 40)] })
    expect(next.rows.weekly).toEqual([{ ...row("openai-weekly", 40), stale: false }])
  })

  test("leaves the other window untouched, so a late response cannot replace it", () => {
    const previous = state()
    const next = applyResult(previous, "5h", { ok: true, rows: [row("openai-5h", 20)] })
    expect(next.rows.weekly).toEqual(previous.rows.weekly)
    expect(next.rows["5h"]).toEqual([{ ...row("openai-5h", 20), stale: false }])
  })

  test("marks only the failed window's last good values stale", () => {
    const previous = state()
    const next = applyResult(previous, "weekly", { ok: false })
    expect(next.rows.weekly).toEqual([{ ...row("openai-weekly", 90), stale: true }])
    expect(next.rows["5h"]).toEqual(previous.rows["5h"])
  })

  test("shows a discovery failure when the window has no last good value", () => {
    const next = applyResult(initialPanelState(), "5h", { ok: false })
    expect(next.rows["5h"]).toEqual([
      {
        id: "providers",
        name: "Providers",
        ok: false,
        remainingPercent: 0,
        resetsAt: 0,
        error: "unavailable",
        stale: false,
      },
    ])
  })

  test("tracks loading per window", () => {
    const next = applyResult(initialPanelState(), "weekly", { ok: true, rows: [row("a", 50)] })
    expect(next.loaded).toEqual({ "5h": false, weekly: true })
  })
})

describe("beginRefresh", () => {
  test("allows one request per window and keeps windows independent", () => {
    const busy = new Set<QuotaWindow>()
    expect(beginRefresh(busy, "5h")).toBe(true)
    expect(beginRefresh(busy, "5h")).toBe(false)
    expect(beginRefresh(busy, "weekly")).toBe(true)
  })

  test("allows a new request after the window finishes", () => {
    const busy = new Set<QuotaWindow>()
    beginRefresh(busy, "5h")
    endRefresh(busy, "5h")
    expect(beginRefresh(busy, "5h")).toBe(true)
  })
})

describe("withTimeout", () => {
  test("returns a settled value", async () => {
    expect(await withTimeout(Promise.resolve(7), 50)).toBe(7)
  })

  test("rejects when the request never settles", async () => {
    await expect(withTimeout(new Promise<never>(() => {}), 10)).rejects.toThrow("timeout")
  })

  test("propagates the original rejection", async () => {
    await expect(withTimeout(Promise.reject(new Error("boom")), 50)).rejects.toThrow("boom")
  })

  test("cancels the underlying work when the deadline expires", async () => {
    let cancelled = false
    await expect(
      withTimeout(
        new Promise<never>(() => {}),
        10,
        () => {
          cancelled = true
        },
      ),
    ).rejects.toThrow("timeout")
    expect(cancelled).toBe(true)
  })
})

describe("loadWindow", () => {
  test("keeps the window selected at request time when the selection changes mid-flight", async () => {
    let selected: QuotaWindow = "5h"
    const busy = new Set<QuotaWindow>()
    const loaded = await loadWindow(
      () => selected,
      busy,
      async () => {
        selected = "weekly"
        return { ok: true, rows: [row("openai-5h", 30)] }
      },
      50,
    )

    expect(loaded).toEqual({
      window: "5h",
      result: { ok: true, rows: [row("openai-5h", 30)] },
    })
    if (!loaded) return
    const next = applyResult(state(), loaded.window, loaded.result)
    expect(next.rows["5h"]).toEqual([{ ...row("openai-5h", 30), stale: false }])
    expect(next.rows.weekly).toEqual(state().rows.weekly)
    expect(busy.size).toBe(0)
  })

  test("returns a failure result when the request times out", async () => {
    const loaded = await loadWindow(
      () => "weekly",
      new Set<QuotaWindow>(),
      () => new Promise<never>(() => {}),
      10,
    )
    expect(loaded).toEqual({ window: "weekly", result: { ok: false } })
  })

  test("skips a second request for the same window", async () => {
    const busy = new Set<QuotaWindow>()
    const first = loadWindow(
      () => "5h",
      busy,
      () => new Promise<never>(() => {}),
      10,
    )
    expect(await loadWindow(() => "5h", busy, async () => ({ ok: true, rows: [] }), 10)).toBeUndefined()
    expect(await first).toEqual({ window: "5h", result: { ok: false } })
  })

  test("aborts the underlying request when the deadline expires", async () => {
    let aborted = false
    const loaded = await loadWindow(
      () => "5h",
      new Set<QuotaWindow>(),
      (_window, signal) =>
        new Promise<never>((_resolve, reject) => {
          if (signal.aborted) {
            aborted = true
            reject(new Error("aborted"))
            return
          }
          signal.addEventListener("abort", () => {
            aborted = true
            reject(new Error("aborted"))
          })
        }),
      10,
    )
    expect(loaded).toEqual({ window: "5h", result: { ok: false } })
    expect(aborted).toBe(true)
  })

  test("cancels pending work when the panel unmounts", async () => {
    const unmount = new AbortController()
    let requestSignal: AbortSignal | undefined
    const pending = loadWindow(
      () => "weekly",
      new Set<QuotaWindow>(),
      (_window, signal) => {
        requestSignal = signal
        return new Promise<never>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")))
        })
      },
      1_000,
      unmount.signal,
    )
    unmount.abort()
    expect(await pending).toEqual({ window: "weekly", result: { ok: false } })
    expect(requestSignal?.aborted).toBe(true)
  })
})
