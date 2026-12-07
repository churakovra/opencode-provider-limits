import { describe, expect, test } from "bun:test"
import {
  buildRows,
  discoveryFailure,
  openaiIntegration,
  openaiProviders,
  quotaKind,
  selectGoProvider,
  unsupportedRow,
} from "../src/providers"
import type { ProviderRef, Row } from "../src/types"

function provider(id: string, extra: Partial<ProviderRef> = {}): ProviderRef {
  return { id, name: id, ...extra }
}

function row(id: string, percent: number): Row {
  return { id, name: id, ok: true, remainingPercent: percent, resetsAt: 0, error: "" }
}

describe("quotaKind", () => {
  test("matches OpenAI by integration", () => {
    expect(quotaKind(provider("chatgpt", { integrationID: "openai" }))).toBe("openai")
  })

  test("matches OpenAI by canonical id", () => {
    expect(quotaKind(provider("openai-work", { canonical: "openai" }))).toBe("openai")
  })

  test("matches a plain OpenAI id", () => {
    expect(quotaKind(provider("openai"))).toBe("openai")
  })

  test("matches OpenCode Go", () => {
    expect(quotaKind(provider("opencode-go", { integrationID: "opencode" }))).toBe("opencode-go")
  })

  test("leaves providers without a quota reader unsupported", () => {
    expect(quotaKind(provider("opencode", { integrationID: "opencode" }))).toBeUndefined()
    expect(quotaKind(provider("custom"))).toBeUndefined()
  })
})

describe("openaiProviders", () => {
  test("keeps only providers the OpenAI reader can serve", () => {
    const providers = [
      provider("openai"),
      provider("opencode", { integrationID: "opencode" }),
      provider("openai-work", { canonical: "openai" }),
    ]
    expect(openaiProviders(providers)).toEqual([providers[0], providers[2]])
  })

  test("returns nothing for a list without OpenAI providers", () => {
    expect(openaiProviders([provider("custom"), provider("opencode-go")])).toEqual([])
  })
})

describe("openaiIntegration", () => {
  test("uses the provider's integration", () => {
    expect(openaiIntegration(provider("chatgpt", { integrationID: "openai" }))).toBe("openai")
  })

  test("defaults to the openai integration for a canonical match", () => {
    expect(openaiIntegration(provider("openai-work", { canonical: "openai" }))).toBe("openai")
  })

  test("defaults to the openai integration for a plain id", () => {
    expect(openaiIntegration(provider("openai"))).toBe("openai")
  })
})

describe("selectGoProvider", () => {
  test("finds the OpenCode Go provider", () => {
    const go = provider("opencode-go", { integrationID: "opencode" })
    expect(selectGoProvider([provider("openai"), go])).toEqual(go)
  })

  test("returns undefined when OpenCode Go is absent", () => {
    expect(selectGoProvider([provider("openai"), provider("opencode")])).toBeUndefined()
  })
})

describe("discoveryFailure", () => {
  test("describes a discovery failure", () => {
    expect(discoveryFailure()).toEqual({
      id: "providers",
      name: "Providers",
      ok: false,
      remainingPercent: 0,
      resetsAt: 0,
      error: "unavailable",
    })
  })
})

describe("buildRows", () => {
  test("returns one row per discovered provider, available first", () => {
    const providers = [provider("openai"), provider("opencode"), provider("opencode-go")]
    const rows = buildRows(providers, [row("openai", 70), row("opencode-go", 90)])
    expect(rows).toEqual([row("openai", 70), row("opencode-go", 90), unsupportedRow(provider("opencode"))])
  })

  test("keeps discovery order inside each availability group", () => {
    const providers = [
      provider("custom-a"),
      provider("openai"),
      provider("custom-b"),
      provider("opencode-go"),
    ]
    const rows = buildRows(providers, [row("openai", 70), row("opencode-go", 90)])
    expect(rows).toEqual([
      row("openai", 70),
      row("opencode-go", 90),
      unsupportedRow(provider("custom-a")),
      unsupportedRow(provider("custom-b")),
    ])
  })

  test("shows a newly discovered provider without a quota reader", () => {
    expect(buildRows([provider("custom", { name: "Custom" })], [])).toEqual([
      unsupportedRow(provider("custom", { name: "Custom" })),
    ])
  })

  test("drops providers that are no longer discovered", () => {
    const rows = buildRows([provider("openai")], [row("openai", 70), row("removed", 40)])
    expect(rows).toEqual([row("openai", 70)])
  })

  test("attaches the OpenCode Go allowance to its provider", () => {
    const go = { ...row("opencode-go", 90), name: "OpenCode Go" }
    expect(buildRows([provider("opencode-go")], [], go)).toEqual([go])
  })

  test("ignores an OpenCode Go allowance when the provider is absent", () => {
    expect(buildRows([provider("openai")], [], row("opencode-go", 90))).toEqual([
      unsupportedRow(provider("openai")),
    ])
  })

  test("returns nothing when discovery finds no providers", () => {
    expect(buildRows([], [row("openai", 70)])).toEqual([])
  })
})
