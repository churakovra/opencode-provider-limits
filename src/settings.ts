import type { QuotaWindow } from "./types"

export type Settings = {
  defaultWindow: QuotaWindow
  refreshSeconds: number
  showOnlyAvailable: boolean
}

export const DEFAULT_SETTINGS: Settings = {
  defaultWindow: "5h",
  refreshSeconds: 60,
  showOnlyAvailable: false,
}

const MIN_REFRESH_SECONDS = 15
const MAX_REFRESH_SECONDS = 3600

/** Values the arrow controls step through, matching Color mode's fixed list. */
export const REFRESH_CHOICES = [15, 30, 60, 120, 300, 900, 1800, 3600] as const

export const SETTING_ROWS = [
  {
    key: "window",
    title: "Default window",
    description: "Quota window shown when the panel loads",
  },
  {
    key: "refresh",
    title: "Refresh interval",
    description: "How often provider quotas refresh",
  },
  {
    key: "filter",
    title: "Show only available",
    description: "Hide providers without a quota for the selected window",
  },
] as const

export type SettingKey = (typeof SETTING_ROWS)[number]["key"]

function isQuotaWindow(value: unknown): value is QuotaWindow {
  return value === "5h" || value === "weekly"
}

function isRefreshSeconds(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= MIN_REFRESH_SECONDS &&
    value <= MAX_REFRESH_SECONDS
  )
}

/** Applies defaults to stored values so bad or older data cannot break the panel. */
export function normalizeSettings(value: unknown): Settings {
  const raw =
    typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
  return {
    defaultWindow: isQuotaWindow(raw.defaultWindow)
      ? raw.defaultWindow
      : DEFAULT_SETTINGS.defaultWindow,
    refreshSeconds: isRefreshSeconds(raw.refreshSeconds)
      ? raw.refreshSeconds
      : DEFAULT_SETTINGS.refreshSeconds,
    showOnlyAvailable: raw.showOnlyAvailable === true,
  }
}

/**
 * Preset intervals, plus a stored custom value so editing never silently
 * replaces a setting that was valid before presets existed.
 */
export function refreshChoices(current: number): number[] {
  const choices: number[] = [...REFRESH_CHOICES]
  if (isRefreshSeconds(current) && !choices.includes(current)) choices.push(current)
  return choices.sort((left, right) => left - right)
}

export function cycleValue<T>(values: readonly T[], current: T, direction: -1 | 1): T {
  if (values.length === 0) return current
  const index = values.indexOf(current)
  if (index === -1) return values[0]!
  return values[(index + direction + values.length) % values.length]!
}

/** Up/down row movement with wrap-around. */
export function moveSelection(index: number, direction: -1 | 1, count: number): number {
  if (count <= 0) return 0
  return (index + direction + count) % count
}

/** The change applied by one arrow press on a settings row. */
export function nextSetting(
  settings: Settings,
  key: SettingKey,
  direction: -1 | 1,
): Partial<Settings> {
  if (key === "window") {
    return {
      defaultWindow: cycleValue(["5h", "weekly"] as const, settings.defaultWindow, direction),
    }
  }
  if (key === "refresh") {
    return {
      refreshSeconds: cycleValue(
        refreshChoices(settings.refreshSeconds),
        settings.refreshSeconds,
        direction,
      ),
    }
  }
  return { showOnlyAvailable: !settings.showOnlyAvailable }
}

export function refreshLabel(seconds: number): string {
  if (seconds >= 3600 && seconds % 3600 === 0) return `${seconds / 3600}h`
  return seconds >= 60 && seconds % 60 === 0 ? `${seconds / 60}m` : `${seconds}s`
}

/** Formatted value shown on the right of a settings row. */
export function settingValue(settings: Settings, key: SettingKey): string {
  if (key === "window") return settings.defaultWindow
  if (key === "refresh") return refreshLabel(settings.refreshSeconds)
  return settings.showOnlyAvailable ? "on" : "off"
}
