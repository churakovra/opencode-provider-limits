import { describe, expect, test } from "bun:test"
import {
  classifyGoError,
  goMeter,
  goRemainingPercent,
  goRow,
  type GoLimits,
} from "../src/go"
import type { ProviderRef } from "../src/types"

const limits: GoLimits = {
  data: {
    go: {
      rolling: { percent: 4, resetsAt: 1 },
      weekly: { percent: 12, resetsAt: 2 },
      monthly: { percent: 0, resetsAt: 3 },
    },
  },
}

describe("goMeter", () => {
  test("reads the rolling meter for the 5h window", () => {
    expect(goMeter(limits, "5h")).toEqual({ percent: 4, resetsAt: 1 })
  })

  test("reads the weekly meter for the weekly window", () => {
    expect(goMeter(limits, "weekly")).toEqual({ percent: 12, resetsAt: 2 })
  })

  test("does not substitute another window when the requested one is missing", () => {
    expect(goMeter({ data: { go: { rolling: { percent: 4, resetsAt: 1 } } } }, "weekly")).toBeUndefined()
  })

  test("returns undefined without a connected workspace", () => {
    expect(goMeter({ data: null }, "5h")).toBeUndefined()
    expect(goMeter({ data: {} }, "5h")).toBeUndefined()
  })

  test("rejects a malformed meter", () => {
    const malformed = {
      data: { go: { rolling: { percent: "4", resetsAt: 1 } } },
    } as unknown as GoLimits
    expect(goMeter(malformed, "5h")).toBeUndefined()
  })
})

describe("goRemainingPercent", () => {
  test("inverts the used percentage", () => {
    expect(goRemainingPercent({ percent: 4, resetsAt: 0 })).toBe(96)
  })

  test("clamps to the 0-100 range", () => {
    expect(goRemainingPercent({ percent: 120, resetsAt: 0 })).toBe(0)
    expect(goRemainingPercent({ percent: -20, resetsAt: 0 })).toBe(100)
  })
})

describe("goRow", () => {
  const provider: ProviderRef = { id: "opencode-go", name: "OpenCode Go" }

  test("builds a row from the requested window", async () => {
    expect(await goRow(async () => limits, provider, "5h")).toEqual({
      id: "opencode-go",
      name: "OpenCode Go",
      ok: true,
      remainingPercent: 96,
      resetsAt: 1,
      error: "",
      source: "go",
    })
  })

  test("forwards the caller's cancellation signal", async () => {
    const controller = new AbortController()
    let received: AbortSignal | undefined
    await goRow(
      async (signal) => {
        received = signal
        return limits
      },
      provider,
      "5h",
      controller.signal,
    )
    expect(received).toBe(controller.signal)
  })

  test("reports a missing window as unsupported instead of using another window", async () => {
    const onlyRolling: GoLimits = { data: { go: { rolling: { percent: 4, resetsAt: 1 } } } }
    expect(await goRow(async () => onlyRolling, provider, "weekly")).toEqual({
      id: "opencode-go",
      name: "OpenCode Go",
      ok: false,
      remainingPercent: 0,
      resetsAt: 0,
      error: "unsupported",
    })
  })

  test("reports a missing workspace as not connected", async () => {
    expect((await goRow(async () => ({ data: null }), provider, "5h")).error).toBe("not_connected")
  })

  test("maps request failures", async () => {
    expect(
      (
        await goRow(async () => {
          throw new Error("UnexpectedStatus: 401")
        }, provider, "5h")
      ).error,
    ).toBe("auth")
    expect(
      (
        await goRow(async () => {
          throw new Error("UnexpectedStatus: 404")
        }, provider, "5h")
      ).error,
    ).toBe("not_connected")
    expect(
      (
        await goRow(async () => {
          throw new Error("socket hang up")
        }, provider, "5h")
      ).error,
    ).toBe("unavailable")
  })
})

describe("classifyGoError", () => {
  test("maps auth and missing-connection statuses", () => {
    expect(classifyGoError(new Error("UnexpectedStatus: 403"))).toBe("auth")
    expect(classifyGoError(new Error("UnexpectedStatus: 404"))).toBe("not_connected")
  })

  test("falls back to unavailable", () => {
    expect(classifyGoError(new Error("boom"))).toBe("unavailable")
    expect(classifyGoError("boom")).toBe("unavailable")
  })
})
