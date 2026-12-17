# opencode-provider-limits

An OpenCode plugin that adds a sidebar block listing every provider OpenCode
discovers and showing how much allowance is left for the ones it can query.

```text
Limits  5h  weekly
OpenAI (Codex): 78% left        3h 4m
OpenCode API: limits not available
OpenCode Go: 96% left           3h 19m
```

## Features

- **Automatic provider list.** The server part calls `ctx.provider.list()` on
  every snapshot, so providers added, renamed, or removed in OpenCode
  configuration appear without editing the plugin. Rows refresh every 60 seconds
  by default and follow the current location.
- **Two quota windows.** The `5h` / `weekly` control in the header switches all
  rows together; the palette command **Provider limits: switch 5h / weekly** does
  the same from the keyboard. Each window has its own cache, so switching never
  shows one window's value for the other.
- **Foldable header.** Click the triangle or **Limits** to collapse the rows.
  The folded header keeps the window control and shows the visible provider
  count. The state persists across restarts and syncs across TUI instances.
- **Readable rows.** Providers with quota data are listed first, then
  unavailable ones, keeping discovery order. Reset times are right-aligned,
  long names are truncated, and rows without a countdown give that column back
  to the label.
- **Two quota readers:**
  - **OpenCode Go** uses the server's `GET /api/experimental/usage/limits` with
    the signed-in OpenCode account. The `5h` window reads `go.rolling`; `weekly`
    reads `go.weekly`.
  - **OpenAI** uses the ChatGPT quota endpoint. It tries the active OpenCode
    OpenAI OAuth credential first, then falls back to the Codex CLI login in
    `~/.codex/auth.json` (or `$CODEX_HOME/auth.json`), only when both logins
    belong to the same ChatGPT account. Rows from the fallback are labelled
    **OpenAI (Codex)**.
- **Graceful failures.** A transient error (`network`, `server_error`,
  `rate_limited`, `unavailable`) keeps the last good value marked `stale`;
  terminal states (`auth`, `not_connected`, `invalid_token`, `unsupported`)
  replace the value with the reason. A failed discovery keeps the last good
  rows marked `stale`, or shows a single `Providers: unavailable` row. A slow
  or failed OpenCode Go request becomes its own row and never discards the
  provider rows already fetched. Refreshes for the same window never overlap,
  and timeouts or unmounts abort the underlying request.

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

If you previously installed the plugin from a local folder
(`~/.config/opencode/plugins/provider-limits/`), remove it: plugins in that
folder load automatically, so keeping both would show the panel twice.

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

`↑`/`↓` moves between rows, `←`/`→` cycles the value (Enter cycles forward),
and `Esc` closes. Clicking a row selects it and cycles it forward.

| Setting | Default | Notes |
| --- | --- | --- |
| Default window | `5h` | Cycles `5h` / `weekly`; selects it in the panel immediately |
| Refresh interval | `60s` | Cycles 15s, 30s, 1m, 2m, 5m, 15m, 30m, 1h; a stored custom value stays in the rotation |
| Show only available providers | off | Hides rows that carry only an error |

Changes save immediately. The header control changes the current view without
changing the saved default. With **Show only available providers** on, rows
with a quota (including 0% remaining and stale last-good values) stay visible;
unsupported, disconnected, and failed rows are hidden.

## Package layout

| File | Part |
| --- | --- |
| `src/index.ts` | Server plugin: discovers providers, resolves the OpenAI credential, registers the RPC |
| `src/tui.tsx` | Sidebar widget: window control, provider rows, settings dialog, storage |
| `src/rpc.ts` | RPC contract between the two parts |
| `src/types.ts` | Row, provider, and quota-window shapes |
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
  `src/tui.tsx` when the data comes from the client).
- **Change defaults or presets**: edit `DEFAULT_SETTINGS` and `REFRESH_CHOICES`
  in `src/settings.ts`.
- **Colour threshold**: `color()` in `src/tui.tsx` marks 10% or less as an error
  colour; unsupported providers use the muted colour.

## Development

```sh
bun install
bun test
bun run typecheck
```

`npm publish` runs `prepublishOnly`, which repeats the tests and typecheck
before uploading the tarball. The test suite covers provider discovery mapping,
quota-reader matching, row assembly, OpenAI and Go window selection, error
mapping, the Codex auth fallback gate, per-window cache isolation, timeout and
unmount cancellation, stale merging, availability ordering, label truncation,
folded-header count, countdown boundaries, and settings normalization.
