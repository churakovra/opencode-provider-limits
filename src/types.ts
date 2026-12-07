export type QuotaWindow = "5h" | "weekly"

export type QuotaSource = "opencode" | "codex" | "go"

export type ProviderRef = {
  id: string
  name: string
  integrationID?: string
  canonical?: string
}

export type Row = {
  id: string
  name: string
  ok: boolean
  remainingPercent: number
  resetsAt: number
  error: string
  /** Source that supplied the value or the failures that replaced it. */
  source?: QuotaSource
  /** Account the value belongs to, so a cached value never crosses accounts. */
  identity?: string
  /** Per-source failure reasons, used to keep a source's last good value. */
  sourceErrors?: Partial<Record<QuotaSource, string>>
}
