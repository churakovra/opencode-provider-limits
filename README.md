# opencode-provider-limits

An OpenCode plugin that adds a TUI sidebar block listing every provider
OpenCode discovers for the current location and showing the allowance left for
the ones it can query.

```text
Limits  5h  weekly
OpenAI (Codex): 78% left        3h 4m
OpenCode API: limits not available
OpenCode Go: 96% left           3h 19m
```

- **The provider list is automatic.** The server part calls
  `ctx.provider.list()` on every snapshot, so providers added, removed, or
  renamed through OpenCode configuration appear without editing this plugin.
  The list follows the current location, and the sidebar refreshes on the
  configured interval (60 seconds by default).
- **Foldable header.** Click the triangle or the **Limits** label to collapse
  the provider rows, like the Todo section. The collapsed header keeps the `5h`
  / `weekly` control and shows the visible provider count, for example `(3)`.
  The folded state persists across restarts and syncs across TUI instances.
- **Two quota windows.** The header shows a clickable `5h` / `weekly` control;
  selecting one switches every provider row together. The palette command
  **Provider limits: switch 5h / weekly** does the same from the keyboard. A
  provider that has no value for the selected window is shown as **limits not
  available**; another window's value is never substituted.
- **Quota support is per provider.** Discovery determines which providers are
  shown; a small quota registry decides which of them can be queried.
  Providers without a reader are shown as **limits not available**. Rows with
  quota data are listed first; unavailable providers follow, and both groups
  keep discovery order. Reset times form a right-aligned column, long provider
  names are shortened with `...`, and rows without a countdown give that column
  back to the label.
- **OpenCode Go** comes from the server's `GET /api/experimental/usage/limits`,
  so it uses the signed-in OpenCode account and needs no key. The `5h` window
  reads `go.rolling`; `weekly` reads `go.weekly`. The allowance is attached only
  when an `opencode-go` provider is discovered.
- **OpenAI** comes from the ChatGPT quota endpoint. The active OpenCode OpenAI
  OAuth credential is tried first and is authoritative. Its token is
  API-audience only, so the quota endpoint usually rejects it; the Codex CLI
  login in `~/.codex/auth.json` (or `$CODEX_HOME/auth.json`) is then used, and
  the row is labelled **OpenAI (Codex)** so the source account is visible. The
  fallback is only used when its ChatGPT account matches the active OpenCode
  account, or when the active account cannot be read, so two accounts are never
  mixed. The credential is resolved through the provider's `integrationID`,
  defaulting to the `openai` integration when discovery matched by canonical ID
  or plain ID.
  Windows are identified by `limit_window_seconds` (five hours or seven days),
  with primary/secondary position as the fallback because OpenAI has moved the
  weekly window into `primary_window`. A quota failure for one provider produces
  a row for that provider only. A discovery failure keeps the last good values
  marked `stale`, or shows a single `Providers: unavailable` row when there is
  nothing to keep.
- Rows refresh on the configured interval. A transient error (`network`,
  `server_error`, `rate_limited`, `unavailable`) keeps the last good value and
  marks that row `stale`. Terminal states (`auth`, `not_connected`,
  `invalid_token`, `unsupported`) replace the value with the reason. The
  last-good value belongs to the account and source that supplied it: a
  different account invalidates it, and a source's own terminal failure
  replaces only that source's value. The `5h` and `weekly` views keep separate
  caches, so switching windows
  never shows one window's value as the other. Refreshes for the same window
  never overlap, a result is stored under the window that requested it, and a
  timed-out or unmounted refresh is aborted. A slow OpenCode Go request has its
  own deadline; a failed Go call becomes its own row and does not discard the
  provider rows already fetched by the snapshot.

## Install

Add the package to the `plugins` list in your global `opencode.json(c)`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-provider-limits"]
}
```

One entry loads both parts: the server part registers the quota RPC, and the
`tui` part adds the sidebar block, palette commands, and settings dialog.

Remove `~/.config/opencode/plugins/provider-limits/` if it is still present.
Plugins in that folder load automatically, so keeping the local copy alongside
the package would show the panel twice.

Requires OpenCode v2.4.5 or newer.

## Settings

Run **Provider limits settings** from the palette. The dialog edits values
inline, like the built-in Settings screen:

```text
Provider limits settings                                      esc

  Default window                                            ‹ 5h ›
  Refresh interval                                            1m
  Show only available                                        off

Quota window shown when the panel loads
```

The active row wraps its value in `‹ ›`; moving away leaves the value plain. The
selected row's description appears in muted text below the list.
`↑/↓` moves between rows, `←/→` cycles the selected value (Enter also cycles
forward), and `Esc` closes. Clicking a row selects it and cycles it forward.

| Setting | Default | Notes |
| --- | --- | --- |
| Default window | `5h` | Cycles `5h` / `weekly`; selects it in the panel immediately |
| Refresh interval | `60s` | Cycles 15s, 30s, 1m, 2m, 5m, 15m, 30m, 1h; a stored custom value stays in the rotation |
| Show only available providers | off | Toggles off / on; hides rows that carry only an error |

Every change saves immediately. The window control in the sidebar changes the
current view without changing the saved default. Settings persist across
restarts and sync across TUI instances.

With **Show only available providers** on, providers with a quota are kept,
including 0% remaining and stale last-good values for the selected window.
Unsupported, disconnected, authentication-failed, and other error-only rows are
hidden. If nothing qualifies, the panel shows **no available provider limits**.

## Package layout

The package is published from this repository and loaded through its `exports`
map:

| File | Part |
| --- | --- |
| `src/index.ts` | Server plugin: discovers providers, resolves the OpenAI credential, registers the RPC |
| `src/tui.tsx` | Sidebar widget: window control, provider rows, settings dialog, storage |
| `src/rpc.ts` | RPC contract between the two parts |
| `src/types.ts` | Row, provider, and quota-window shapes used by both parts |
| `src/providers.ts` | Quota-reader matching and provider-to-row assembly |
| `src/openai.ts` | JWT account id, Codex auth fallback, quota request, window classification |
| `src/openai-row.ts` | Account-safe primary/Codex row assembly and source provenance |
| `src/go.ts` | OpenCode Go window selection |
| `src/render.ts` | Stale merge, filtering, labels/truncation, countdown formatting |
| `src/panel.ts` | Per-window panel state, refresh results, in-flight tracking, timeout cancellation |
| `src/settings.ts` | Defaults, stored-value normalization, arrow value cycling, refresh presets |

## Customise

- **Move the block**: change `append: "sidebar.content"` in `src/tui.tsx` to
  `prepend`, or use `sidebar.footer` for a one-line strip.
- **Add a quota reader**: extend `QuotaKind` and `quotaKind()` in
  `src/providers.ts`, then produce the matching row in `src/index.ts` (or in
  `src/tui.tsx` when the data comes from the client). No provider list to maintain.
- **Change the defaults or presets**: `DEFAULT_SETTINGS` and `REFRESH_CHOICES`
  in `src/settings.ts`.
- **Colour threshold**: `color()` in `src/tui.tsx` marks 10% or less as an error
  colour. Unsupported providers use the muted colour.

## Development

```sh
bun install
bun test
bun run typecheck
```

`npm publish` runs `prepublishOnly`, which repeats the tests and typecheck
before uploading the tarball.

## Tests

```sh
bun test
```

Covers provider discovery mapping, quota-reader matching, row assembly,
remaining-percentage clamp, OpenAI and Go window selection, missing-window
handling, transient-vs-terminal missing reasons, per-window Codex labelling,
HTTP/network error mapping, JWT account extraction, Codex token expiry, source
selection, setting normalization, arrow value cycling, refresh presets,
per-window cache isolation, in-flight tracking, request timeout cancellation,
unmount cancellation, the source-aware stale merge, the same-account Codex
fallback gate, account identity changes, availability ordering, label
truncation, the folded-header count, and the countdown boundaries.
