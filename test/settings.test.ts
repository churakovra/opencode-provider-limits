import { describe, expect, test } from "bun:test"
import {
  cycleValue,
  DEFAULT_SETTINGS,
  moveSelection,
  nextSetting,
  normalizeSettings,
  refreshChoices,
  refreshLabel,
  settingValue,
  type Settings,
} from "../src/settings"

const settings: Settings = { defaultWindow: "5h", refreshSeconds: 60, showOnlyAvailable: false }

describe("normalizeSettings", () => {
  test("falls back to the defaults for missing data", () => {
    expect(normalizeSettings(undefined)).toEqual(DEFAULT_SETTINGS)
    expect(normalizeSettings(null)).toEqual(DEFAULT_SETTINGS)
    expect(normalizeSettings("weekly")).toEqual(DEFAULT_SETTINGS)
  })

  test("keeps valid stored values", () => {
    expect(
      normalizeSettings({ defaultWindow: "weekly", refreshSeconds: 120, showOnlyAvailable: true }),
    ).toEqual({ defaultWindow: "weekly", refreshSeconds: 120, showOnlyAvailable: true })
  })

  test("rejects an unknown window", () => {
    expect(normalizeSettings({ defaultWindow: "monthly" }).defaultWindow).toBe("5h")
  })

  test("rejects an interval outside the allowed range", () => {
    for (const refreshSeconds of [0, 14, 3601, -60, 1.5, Number.NaN, "60"]) {
      expect(normalizeSettings({ refreshSeconds }).refreshSeconds).toBe(60)
    }
  })

  test("treats only true as enabled", () => {
    expect(normalizeSettings({ showOnlyAvailable: "yes" }).showOnlyAvailable).toBe(false)
    expect(normalizeSettings({ showOnlyAvailable: false }).showOnlyAvailable).toBe(false)
  })
})

describe("refreshChoices", () => {
  test("returns the presets in order", () => {
    expect(refreshChoices(60)).toEqual([15, 30, 60, 120, 300, 900, 1800, 3600])
  })

  test("keeps a stored custom value in order", () => {
    expect(refreshChoices(45)).toEqual([15, 30, 45, 60, 120, 300, 900, 1800, 3600])
  })

  test("ignores an invalid custom value", () => {
    expect(refreshChoices(10)).toEqual([15, 30, 60, 120, 300, 900, 1800, 3600])
  })
})

describe("cycleValue", () => {
  test("steps forward and wraps", () => {
    expect(cycleValue(["a", "b", "c"], "b", 1)).toBe("c")
    expect(cycleValue(["a", "b", "c"], "c", 1)).toBe("a")
  })

  test("steps backward and wraps", () => {
    expect(cycleValue(["a", "b", "c"], "a", -1)).toBe("c")
  })

  test("starts at the first value when the current one is unknown", () => {
    expect(cycleValue(["a", "b"], "x", 1)).toBe("a")
  })
})

describe("moveSelection", () => {
  test("moves down and up with wrap-around", () => {
    expect(moveSelection(0, 1, 3)).toBe(1)
    expect(moveSelection(2, 1, 3)).toBe(0)
    expect(moveSelection(0, -1, 3)).toBe(2)
  })

  test("returns the first row for an empty list", () => {
    expect(moveSelection(2, 1, 0)).toBe(0)
  })
})

describe("nextSetting", () => {  test("cycles the default window", () => {
    expect(nextSetting(settings, "window", 1)).toEqual({ defaultWindow: "weekly" })
    expect(nextSetting({ ...settings, defaultWindow: "weekly" }, "window", 1)).toEqual({
      defaultWindow: "5h",
    })
    expect(nextSetting(settings, "window", -1)).toEqual({ defaultWindow: "weekly" })
  })

  test("cycles the refresh presets and wraps", () => {
    expect(nextSetting(settings, "refresh", 1)).toEqual({ refreshSeconds: 120 })
    expect(nextSetting({ ...settings, refreshSeconds: 3600 }, "refresh", 1)).toEqual({
      refreshSeconds: 15,
    })
  })

  test("keeps a custom refresh value in the rotation", () => {
    const custom = { ...settings, refreshSeconds: 45 }
    expect(nextSetting(custom, "refresh", 1)).toEqual({ refreshSeconds: 60 })
    expect(nextSetting(custom, "refresh", -1)).toEqual({ refreshSeconds: 30 })
  })

  test("toggles the availability filter", () => {
    expect(nextSetting(settings, "filter", 1)).toEqual({ showOnlyAvailable: true })
    expect(nextSetting({ ...settings, showOnlyAvailable: true }, "filter", -1)).toEqual({
      showOnlyAvailable: false,
    })
  })
})

describe("settingValue", () => {
  test("shows the value used by the arrow control", () => {
    expect(settingValue(settings, "window")).toBe("5h")
    expect(settingValue(settings, "refresh")).toBe("1m")
    expect(settingValue(settings, "filter")).toBe("off")
  })

  test("formats the weekly and enabled states", () => {
    expect(
      settingValue(
        { defaultWindow: "weekly", refreshSeconds: 3600, showOnlyAvailable: true },
        "window",
      ),
    ).toBe("weekly")
    expect(
      settingValue(
        { defaultWindow: "weekly", refreshSeconds: 3600, showOnlyAvailable: true },
        "refresh",
      ),
    ).toBe("1h")
    expect(
      settingValue(
        { defaultWindow: "weekly", refreshSeconds: 3600, showOnlyAvailable: true },
        "filter",
      ),
    ).toBe("on")
  })
})

describe("refreshLabel", () => {
  test("uses minutes for whole minutes", () => {
    expect(refreshLabel(60)).toBe("1m")
    expect(refreshLabel(120)).toBe("2m")
  })

  test("uses hours for whole hours", () => {
    expect(refreshLabel(3600)).toBe("1h")
  })

  test("keeps seconds otherwise", () => {
    expect(refreshLabel(30)).toBe("30s")
    expect(refreshLabel(90)).toBe("90s")
  })
})
