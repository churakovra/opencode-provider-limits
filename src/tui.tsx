/** @jsxImportSource @opentui/solid */
import { TextAttributes, type BoxRenderable } from "@opentui/core"
import { Plugin, usePlugin } from "@opencode/plugin/tui"
import type { ResolvedTheme } from "@opencode/theme/tui"
import { createEffect, createSignal, For, on, onCleanup, onMount, Show } from "solid-js"
import { goRow } from "./go"
import {
  applyResult,
  initialPanelState,
  loadWindow,
  withTimeout,
  type FetchResult,
} from "./panel"
import { buildRows, providerFailure, selectGoProvider } from "./providers"
import {
  foldedCount,
  labelText,
  roomFor,
  TIME_COLUMN,
  timeText,
  visibleRows,
  type UiRow,
} from "./render"
import { ProviderLimitsRpc, type Snapshot } from "./rpc"
import {
  DEFAULT_SETTINGS,
  moveSelection,
  nextSetting,
  normalizeSettings,
  SETTING_ROWS,
  settingValue,
  type SettingKey,
  type Settings,
} from "./settings"
import type { QuotaWindow } from "./types"

const SNAPSHOT_TIMEOUT_MS = 22_000
const GO_REQUEST_TIMEOUT_MS = 5_000
// Leave room for a full snapshot and a timed-out Go request, so a slow Go call
// can never discard rows that the snapshot already produced.
const REQUEST_TIMEOUT_MS = SNAPSHOT_TIMEOUT_MS + GO_REQUEST_TIMEOUT_MS + 2_000

function LimitsPanel(props: {
  theme: ResolvedTheme
  window: () => QuotaWindow
  setWindow: (window: QuotaWindow) => void
  refreshSeconds: () => number
  showOnlyAvailable: () => boolean
  open: () => boolean
  toggleOpen: () => Promise<void>
  fetchRows: (window: QuotaWindow, signal: AbortSignal) => Promise<FetchResult>
  ready: () => Promise<void>
}) {
  const [state, setState] = createSignal(initialPanelState())
  const [width, setWidth] = createSignal<number | undefined>(undefined)
  const [now, setNow] = createSignal(Date.now())
  const busy = new Set<QuotaWindow>()
  const controller = new AbortController()
  let container: BoxRenderable | undefined
  let disposed = false

  // Measurement is best-effort: `width` stays undefined and labelText falls
  // back to a fixed name cap if the layout API is unavailable.
  const measure = () => {
    if (disposed) return
    try {
      const next = container?.getLayout().width ?? 0
      if (next > 0) setWidth(next)
    } catch {}
  }

  const refresh = async () => {
    measure()
    const loaded = await loadWindow(
      props.window,
      busy,
      props.fetchRows,
      REQUEST_TIMEOUT_MS,
      controller.signal,
    )
    if (!disposed && loaded) {
      setState((previous) => applyResult(previous, loaded.window, loaded.result))
    }
  }

  onMount(() => {
    void refresh()
    // Best-effort second measurement after the first layout pass.
    void props.ready().then(measure, () => {})
  })

  // A switch fetches the other window immediately. `applyResult` stores the
  // response under the window that requested it, so a late response cannot
  // replace the window currently on screen.
  createEffect(
    on(
      () => props.window(),
      () => void refresh(),
      { defer: true },
    ),
  )

  createEffect(() => {
    const id = setInterval(() => void refresh(), props.refreshSeconds() * 1000)
    onCleanup(() => clearInterval(id))
  })

  // Countdowns advance independently of quota refreshes.
  createEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000)
    onCleanup(() => clearInterval(id))
  })

  onCleanup(() => {
    disposed = true
    controller.abort()
  })

  const rows = () => state().rows[props.window()]
  const loaded = () => state().loaded[props.window()]
  const visible = () => visibleRows(rows(), props.showOnlyAvailable())
  const countText = () => foldedCount(loaded() ? visible().length : undefined)

  const color = (row: UiRow) => {
    if (row.stale || row.error === "unsupported") return props.theme.text.muted
    if (!row.ok || row.remainingPercent <= 10) return props.theme.text.feedback.error.base
    return props.theme.text.base
  }

  const windowControl = (window: QuotaWindow) => {
    const active = () => props.window() === window
    return (
      <box flexShrink={0} onMouseUp={() => props.setWindow(window)}>
        <text
          selectable={false}
          wrapMode="none"
          fg={active() ? props.theme.text.base : props.theme.text.muted}
          attributes={active() ? TextAttributes.BOLD : 0}
        >
          {window}
        </text>
      </box>
    )
  }

  return (
    <box
      ref={(element) => {
        container = element
        measure()
      }}
      onSizeChange={measure}
      width="100%"
      flexDirection="column"
    >
      <box flexDirection="row" width="100%" gap={1}>
        <box
          flexDirection="row"
          gap={1}
          flexShrink={0}
          onMouseDown={() => void props.toggleOpen()}
        >
          <text selectable={false} wrapMode="none" fg={props.theme.text.base}>
            {props.open() ? "▼" : "▶"}
          </text>
          <text wrapMode="none">
            <b>Limits</b>
          </text>
          <Show when={!props.open() && countText() !== ""}>
            <text selectable={false} wrapMode="none" fg={props.theme.text.muted}>
              {countText()}
            </text>
          </Show>
        </box>
        <box flexGrow={1} />
        {windowControl("5h")}
        {windowControl("weekly")}
      </box>

      <Show when={props.open()}>
        <Show when={!loaded()}>
          <text fg={props.theme.text.muted}>loading...</text>
        </Show>

        <Show when={loaded() && visible().length === 0}>
          <text fg={props.theme.text.muted}>
            {props.showOnlyAvailable() ? "no available provider limits" : "no providers"}
          </text>
        </Show>

        <For each={visible()}>
          {(row) => {
            const time = () => timeText(row, now())
            const hasTime = () => time() !== ""
            return (
              <box flexDirection="row" width="100%">
                <text flexGrow={1} truncate fg={color(row)}>
                  {labelText(row, roomFor(width(), hasTime()))}
                </text>
                <Show when={hasTime()}>
                  <text
                    width={TIME_COLUMN}
                    truncate
                    textAlign="right"
                    fg={props.theme.text.muted}
                  >
                    {time()}
                  </text>
                </Show>
              </box>
            )
          }}
        </For>
      </Show>
    </box>
  )
}

function SettingsDialog(props: {
  theme: ResolvedTheme
  settings: () => Settings
  updateSettings: (mutation: (draft: Settings) => void) => Promise<void>
  setWindow: (window: QuotaWindow) => void
}) {
  const ctx = usePlugin()
  const [selected, setSelected] = createSignal(0)
  const [saving, setSaving] = createSignal(false)
  let closed = false

  const close = () => {
    if (closed) return
    closed = true
    ctx.ui.dialog.clear()
  }

  const move = (delta: -1 | 1) => {
    setSelected((index) => moveSelection(index, delta, SETTING_ROWS.length))
  }

  const change = async (key: SettingKey, direction: -1 | 1) => {
    if (saving()) return
    const patch = nextSetting(props.settings(), key, direction)
    setSaving(true)
    try {
      await props.updateSettings((draft) => {
        if (patch.defaultWindow !== undefined) draft.defaultWindow = patch.defaultWindow
        if (patch.refreshSeconds !== undefined) draft.refreshSeconds = patch.refreshSeconds
        if (patch.showOnlyAvailable !== undefined) {
          draft.showOnlyAvailable = patch.showOnlyAvailable
        }
      })
      if (patch.defaultWindow !== undefined) props.setWindow(patch.defaultWindow)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      ctx.ui.toast.show({
        title: "Provider limits",
        message: `Settings could not be saved: ${message}`,
        variant: "error",
      })
    } finally {
      if (!closed) setSaving(false)
    }
  }

  const rowKey = () => SETTING_ROWS[selected()]!.key

  ctx.keymap.layer(() => ({
    mode: "global",
    priority: 100,
    commands: [
      {
        id: "provider-limits.settings.up",
        title: "Previous setting",
        bind: "up",
        run: () => move(-1),
      },
      {
        id: "provider-limits.settings.down",
        title: "Next setting",
        bind: "down",
        run: () => move(1),
      },
      {
        id: "provider-limits.settings.left",
        title: "Previous value",
        bind: "left",
        run: () => void change(rowKey(), -1),
      },
      {
        id: "provider-limits.settings.right",
        title: "Next value",
        bind: "right",
        run: () => void change(rowKey(), 1),
      },
      {
        id: "provider-limits.settings.cycle",
        title: "Change value",
        bind: "return",
        run: () => void change(rowKey(), 1),
      },
      {
        id: "provider-limits.settings.close",
        title: "Close settings",
        bind: "escape",
        run: close,
      },
    ],
  }))

  return (
    <box flexDirection="column" width="100%" paddingLeft={3} paddingRight={3} paddingBottom={1}>
      <box flexDirection="row" width="100%" justifyContent="space-between" gap={1}>
        <text>
          <b>Provider limits settings</b>
        </text>
        <box onMouseUp={close}>
          <text selectable={false} fg={props.theme.text.muted}>
            esc
          </text>
        </box>
      </box>

      <box
        flexDirection="column"
        marginLeft={-3}
        marginRight={-3}
        paddingLeft={1}
        paddingRight={1}
        paddingTop={1}
      >
        <For each={SETTING_ROWS}>
          {(row, index) => {
            const active = () => selected() === index()
            const value = () => settingValue(props.settings(), row.key)
            return (
              <box
                flexDirection="row"
                width="100%"
                paddingLeft={3}
                paddingRight={4}
                backgroundColor={
                  active() ? props.theme.background.action.primary.focused : undefined
                }
                onMouseUp={() => {
                  setSelected(index())
                  void change(row.key, 1)
                }}
              >
                <text
                  selectable={false}
                  flexGrow={1}
                  fg={active() ? props.theme.text.action.primary.focused : props.theme.text.base}
                  attributes={active() ? TextAttributes.BOLD : 0}
                >
                  {row.title}
                </text>
                <text
                  selectable={false}
                  flexShrink={0}
                  fg={active() ? props.theme.text.action.primary.focused : props.theme.text.muted}
                >
                  {active() ? `‹ ${value()} ›` : `  ${value()}  `}
                </text>
              </box>
            )
          }}
        </For>
      </box>

      <box paddingTop={1} paddingLeft={1} paddingRight={1} flexShrink={0}>
        <text wrapMode="word" fg={props.theme.text.muted}>
          {SETTING_ROWS[selected()]!.description}
        </text>
      </box>
    </box>
  )
}

export default Plugin.define({
  id: "provider-limits",
  setup(ctx) {
    const [stored, updateSettings] = ctx.storage.store("provider-limits-settings", {
      initial: DEFAULT_SETTINGS,
    })
    const settings = () => normalizeSettings(stored)
    const [view, updateView] = ctx.storage.store("provider-limits-view", {
      initial: { open: true },
    })

    const toggleOpen = async () => {
      try {
        await updateView((draft) => {
          draft.open = !draft.open
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        ctx.ui.toast.show({
          title: "Provider limits",
          message: `Panel state could not be saved: ${message}`,
          variant: "error",
        })
      }
    }

    const [window, setWindow] = createSignal<QuotaWindow>(settings().defaultWindow)

    const fetchRows = async (window: QuotaWindow, signal: AbortSignal): Promise<FetchResult> => {
      const snapshotController = new AbortController()
      const snapshotSignal = AbortSignal.any([signal, snapshotController.signal])
      const snapshot = (await withTimeout(
        ctx.client.rpc(ProviderLimitsRpc).snapshot({ window }, { signal: snapshotSignal }),
        SNAPSHOT_TIMEOUT_MS,
        () => snapshotController.abort(),
      )) as Snapshot
      if (snapshot.providers.length === 0) {
        // The server returns a discovery-failure row, or an empty list when
        // discovery succeeded without providers.
        return snapshot.items.length === 0 ? { ok: true, rows: [] } : { ok: false }
      }

      const goProvider = selectGoProvider(snapshot.providers)
      const location = ctx.location ? { directory: ctx.location.directory } : undefined
      let go: Awaited<ReturnType<typeof goRow>> | undefined
      if (goProvider) {
        const goController = new AbortController()
        const goSignal = AbortSignal.any([signal, goController.signal])
        try {
          go = await withTimeout(
            goRow(
              (requestSignal) =>
                ctx.client.experimental.usage.limits(location ? { location } : undefined, {
                  signal: requestSignal,
                }),
              goProvider,
              window,
              goSignal,
            ),
            GO_REQUEST_TIMEOUT_MS,
            () => goController.abort(),
          )
        } catch {
          go = providerFailure(goProvider, "unavailable")
        }
      }

      return { ok: true, rows: buildRows(snapshot.providers, snapshot.items, go) }
    }

    const showSettings = () => {
      ctx.ui.dialog.show(() => (
        <SettingsDialog
          theme={ctx.theme}
          settings={settings}
          updateSettings={updateSettings}
          setWindow={setWindow}
        />
      ))
      // Showing a dialog resets these, so set them after show.
      ctx.ui.dialog.set({ size: "medium", centered: true })
    }

    ctx.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "provider-limits.settings",
          title: "Provider limits settings",
          group: "Provider limits",
          palette: true,
          run: () => showSettings(),
        },
        {
          id: "provider-limits.switch-window",
          title: "Provider limits: switch 5h / weekly",
          group: "Provider limits",
          palette: true,
          run: () => setWindow((previous) => (previous === "5h" ? "weekly" : "5h")),
        },
      ],
    }))

    return ctx.ui.slot({
      append: "sidebar.content",
      render: () => (
        <LimitsPanel
          theme={ctx.theme}
          window={window}
          setWindow={setWindow}
          refreshSeconds={() => settings().refreshSeconds}
          showOnlyAvailable={() => settings().showOnlyAvailable}
          open={() => view.open !== false}
          toggleOpen={toggleOpen}
          fetchRows={fetchRows}
          ready={() => ctx.renderer.idle()}
        />
      ),
    })
  },
})
