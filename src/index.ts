import { Plugin } from "@opencode/plugin"
import { fetchOpenAiLimits, readCodexAuth } from "./openai"
import { createOpenAiSources, openAiRow, primaryOpenAi } from "./openai-row"
import { discoveryFailure, openaiProviders, providerFailure } from "./providers"
import { ProviderLimitsRpc, type Snapshot } from "./rpc"
import type { ProviderRef as Ref, QuotaWindow } from "./types"

type PluginContext = Parameters<Parameters<typeof Plugin.define>[0]["setup"]>[0]

function toRef(provider: {
  id: string
  name: string
  integrationID?: string
  canonical?: string
}): Ref {
  const ref: Ref = { id: provider.id, name: provider.name }
  if (provider.integrationID !== undefined) ref.integrationID = provider.integrationID
  if (provider.canonical !== undefined) ref.canonical = provider.canonical
  return ref
}

async function discover(ctx: PluginContext): Promise<Ref[]> {
  const { data } = await ctx.provider.list({ location: { directory: ctx.location.directory } })
  return data.map(toRef)
}

export default Plugin.define({
  id: "provider-limits",
  async setup(ctx) {
    const registration = await ctx.rpc.register(ProviderLimitsRpc, {
      snapshot: async (input, context): Promise<Snapshot> => {
        // The RPC contract is declared with JSON Schema, so its TypeScript
        // handler input is `unknown`; the schema above is the source of truth.
        const { window } = input as { window: QuotaWindow }
        let discovered: Ref[]
        try {
          discovered = await discover(ctx)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          console.error("provider-limits: discovery failed:", message)
          return { providers: [], items: [discoveryFailure()] }
        }

        const sources = createOpenAiSources(
          (integrationID) => primaryOpenAi(ctx, integrationID, context.signal),
          readCodexAuth,
          (auth) => fetchOpenAiLimits(auth.access, auth.accountId, context.signal),
        )

        const items = await Promise.all(
          openaiProviders(discovered).map(async (provider) => {
            try {
              return await openAiRow(provider, window, sources.primary, sources.codex)
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error)
              console.error(`provider-limits: ${provider.id} quota failed:`, message)
              return providerFailure(provider, "unavailable")
            }
          }),
        )

        return { providers: discovered, items }
      },
    })

    return () => registration.dispose()
  },
})
