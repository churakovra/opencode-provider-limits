import { describe, expect, test } from "bun:test"
import {
  foldedCount,
  formatCountdown,
  labelText,
  mergeRows,
  roomFor,
  timeText,
  truncateName,
  type UiRow,
  visibleRows,
} from "../src/render"
import type { Row } from "../src/types"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

function row(id: string, percent: number, resetsAt = 0): Row {
  return { id, name: id, ok: true, remainingPercent: percent, resetsAt, error: "" }
}

function errorRow(id: string, error: string): Row {
  return { id, name: id, ok: false, remainingPercent: 0, resetsAt: 0, error }
}

function sourcedRow(
  id: string,
  percent: number,
  source: Row["source"],
  identity?: string,
): Row {
  return { ...row(id, percent), source, identity }
}

function failedRow(
  id: string,
  error: string,
  sourceErrors: Row["sourceErrors"],
  identity?: string,
): Row {
  return { ...errorRow(id, error), sourceErrors, identity }
}

function ui(row: Row, stale = false): UiRow {
  return { ...row, stale }
}

describe("mergeRows", () => {
  test("replaces a stale row with fresh data", () => {
    expect(mergeRows([ui(row("a", 50), true)], [row("a", 40)])).toEqual([ui(row("a", 40))])
  })

  test("keeps the last good value through a transient error", () => {
    for (const error of ["network", "server_error", "rate_limited", "unavailable"]) {
      expect(mergeRows([ui(row("a", 50))], [errorRow("a", error)])).toEqual([
        ui(row("a", 50), true),
      ])
    }
  })

  test("shows a terminal error instead of the last good value", () => {
    for (const error of ["auth", "not_connected", "invalid_token", "unsupported"]) {
      expect(mergeRows([ui(row("a", 50))], [errorRow("a", error)])).toEqual([
        ui(errorRow("a", error)),
      ])
    }
  })

  test("shows an error when there is no previous value", () => {
    expect(mergeRows([], [errorRow("a", "network")])).toEqual([ui(errorRow("a", "network"))])
  })

  test("keeps providers independent", () => {
    const merged = mergeRows(
      [ui(row("a", 50)), ui(row("b", 70))],
      [row("a", 40), errorRow("b", "network")],
    )
    expect(merged).toEqual([ui(row("a", 40)), ui(row("b", 70), true)])
  })

  test("keeps a Codex value through the owning source's transient error", () => {
    const previous = ui(sourcedRow("a", 50, "codex", "acc_1"))
    expect(
      mergeRows(
        [previous],
        [
          failedRow(
            "a",
            "auth",
            { opencode: "auth", codex: "network" },
            "acc_1",
          ),
        ],
      ),
    ).toEqual([ui(sourcedRow("a", 50, "codex", "acc_1"), true)])
  })

  test("does not keep a value when the account changed", () => {
    const previous = ui(sourcedRow("a", 50, "codex", "acc_old"))
    const next = failedRow(
      "a",
      "network",
      { opencode: "network", codex: "network" },
      "acc_new",
    )
    expect(mergeRows([previous], [next])).toEqual([ui(next)])
  })

  test("does not keep a value when its source succeeded without the window", () => {
    const previous = ui(sourcedRow("a", 50, "codex"))
    const next = failedRow("a", "network", { opencode: "network" })
    expect(mergeRows([previous], [next])).toEqual([ui(next)])
  })

  test("orders restored values before error-only rows", () => {
    const merged = mergeRows(
      [ui(sourcedRow("b", 70, "codex"))],
      [errorRow("a", "unsupported"), failedRow("b", "network", { codex: "network" })],
    )
    expect(merged.map(({ id, ok, stale }) => ({ id, ok, stale }))).toEqual([
      { id: "b", ok: true, stale: true },
      { id: "a", ok: false, stale: false },
    ])
  })
})

describe("truncateName", () => {
  test("keeps a name that fits", () => {
    expect(truncateName("OpenAI", 10)).toBe("OpenAI")
  })

  test("ends an overlong name with three dots", () => {
    expect(truncateName("A very long provider name", 10)).toBe("A very ...")
  })

  test("drops the dots only below four available columns", () => {
    expect(truncateName("OpenAI", 4)).toBe("O...")
    expect(truncateName("OpenAI", 3)).toBe("Ope")
    expect(truncateName("OpenAI", 0)).toBe("")
  })
})

describe("roomFor", () => {
  test("is unknown until the width is measured", () => {
    expect(roomFor(undefined, true)).toBeUndefined()
    expect(roomFor(undefined, false)).toBeUndefined()
  })

  test("reserves the countdown column and a gap when a time is shown", () => {
    expect(roomFor(30, true)).toBe(21)
  })

  test("gives the space to the label when there is no time", () => {
    expect(roomFor(30, false)).toBe(29)
  })

  test("never goes negative on a narrow panel", () => {
    expect(roomFor(5, true)).toBe(0)
    expect(roomFor(5, false)).toBe(4)
  })
})

describe("labelText", () => {
  const long = ui({ ...row("a", 78), name: "A very long provider name" })

  test("keeps the value after a truncated name", () => {
    expect(labelText(long, 24)).toBe("A very long...: 78% left")
  })

  test("fits a name exactly at the boundary", () => {
    expect(labelText(ui({ ...row("a", 50), name: "abcd" }), 14)).toBe("abcd: 50% left")
  })

  test("drops the name when the column is measured too narrow", () => {
    expect(labelText(long, 0)).toBe(": 78% left")
  })

  test("caps long names when the width is unknown", () => {
    expect(labelText(long)).toBe("A very long pro...: 78% left")
  })

  test("labels unsupported providers", () => {
    const unsupported = ui({ ...errorRow("a", "unsupported"), name: "OpenCode API" })
    expect(labelText(unsupported, 40)).toBe("OpenCode API: limits not available")
  })

  test("keeps the stale marker", () => {
    expect(labelText(ui(row("a", 78), true), 30)).toBe("a: 78% left · stale")
  })
})

describe("timeText", () => {
  const now = 1_000_000_000_000

  test("shows the countdown for a live value", () => {
    expect(timeText(ui(row("a", 78, now + 3 * HOUR)), now)).toBe("3h 0m")
  })

  test("shows nothing for stale, failed, or missing values", () => {
    expect(timeText(ui(row("a", 78, now + HOUR), true), now)).toBe("")
    expect(timeText(ui(errorRow("a", "auth")), now)).toBe("")
    expect(timeText(ui(row("a", 78)), now)).toBe("")
  })
})

describe("visibleRows", () => {
  const rows = [
    ui(row("live", 50)),
    ui(row("empty", 0)),
    ui(row("stale", 80), true),
    ui(errorRow("unsupported", "unsupported")),
    ui(errorRow("auth", "auth")),
  ]

  test("keeps every row when filtering is off", () => {
    expect(visibleRows(rows, false)).toEqual(rows)
  })

  test("keeps quota values, including 0% and stale, and drops error-only rows", () => {
    expect(visibleRows(rows, true)).toEqual([rows[0], rows[1], rows[2]])
  })

  test("returns an empty list when nothing has a quota", () => {
    expect(visibleRows([ui(errorRow("auth", "auth"))], true)).toEqual([])
  })
})

describe("foldedCount", () => {
  test("shows nothing until the first snapshot arrives", () => {
    expect(foldedCount(undefined)).toBe("")
  })

  test("shows the visible provider count", () => {
    expect(foldedCount(0)).toBe("(0)")
    expect(foldedCount(1)).toBe("(1)")
    expect(foldedCount(3)).toBe("(3)")
  })
})

describe("formatCountdown", () => {
  const now = 1_000_000_000_000

  test("shows days and hours", () => {
    expect(formatCountdown(now + 2 * DAY + 3 * HOUR, now)).toBe("2d 3h")
  })

  test("shows hours and minutes", () => {
    expect(formatCountdown(now + 3 * HOUR + 4 * MINUTE, now)).toBe("3h 4m")
  })

  test("shows minutes", () => {
    expect(formatCountdown(now + 5 * MINUTE, now)).toBe("5m")
  })

  test("shows <1m for the final minute", () => {
    expect(formatCountdown(now + 30_000, now)).toBe("<1m")
  })

  test("shows now once the window passed", () => {
    expect(formatCountdown(now - 1, now)).toBe("now")
    expect(formatCountdown(now, now)).toBe("now")
  })
})
