# opencode-provider-limits

An OpenCode plugin that adds a sidebar block showing how much quota is left for each provider OpenCode discovers.

```text
Limits  5h  weekly
OpenAI (Codex): 78% left        3h 4m
OpenCode API: limits not available
OpenCode Go: 96% left           3h 19m
```

## What it does

- Lists providers from OpenCode's discovery (`ctx.provider.list()`) and refreshes every 60 seconds by default.
- Shows `5h` and `weekly` quota windows, switched together from the header or the palette command **Provider limits: switch 5h / weekly**. Each window has its own cache.
- Supports **OpenCode Go** (`GET /api/experimental/usage/limits`, signed-in account) and **OpenAI** (ChatGPT quota endpoint; uses the active OpenCode OAuth credential or the Codex CLI login in `~/.codex/auth.json` when it belongs to the same account).
- Transient errors keep the last good value marked `stale`; terminal errors show the reason. Providers without a quota reader show `limits not available`.
- The header folds like the Todo section; the folded state persists and syncs across TUI instances.

## Install

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-provider-limits"]
}
```

Requires OpenCode v2.4.5 or newer. Remove any old local copy in `~/.config/opencode/plugins/provider-limits/` to avoid showing the panel twice.

## Settings

Run **Provider limits settings** from the palette (`↑`/`↓` to move, `←`/`→` or Enter to change, `Esc` to close):

| Setting | Default | Notes |
| --- | --- | --- |
| Default window | `5h` | `5h` or `weekly` |
| Refresh interval | `60s` | 15s to 1h |
| Show only available providers | off | Hides error-only rows |

Changes save immediately. The header control switches the current view without changing the saved default.

## Development

```sh
bun install
bun test
bun run typecheck
```

MIT licensed.
