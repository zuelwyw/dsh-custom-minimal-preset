/**
 * Guard plugin for the “定制极简模式” preset.
 *
 * The preset declares its own shell and image tools. Every other tool a host
 * plugin registers globally would normally be inherited by the Agent, so this
 * plugin applies a per-Agent allow mask through `agent.ctx.tools.restrict`.
 * The mask is kept at the Agent scope so the preset's own tools stay visible
 * and only whitelisted inherited tools remain.
 */

export const inject = ['tools']

const DEFAULT_PRESET_ID = 'minimal-custom'
const CORE_TOOLS = process.platform === 'win32' ? ['pwsh', 'read_image'] : ['bash', 'read_image']

/**
 * Prompt sections this preset keeps. The official minimal preset uses
 * `persona.complete`, which restores the persona as the sole section after
 * assembly and would discard the guidance of whitelisted tools and plan mode.
 * This filter gives the same minimal prompt while retaining those sections.
 */
const KEEP_PROMPT_SECTIONS = new Set([
  'deployment:persona-prefix',
  'deployment:persona-suffix',
  'tool:web_search',
  'tool:web_fetch',
  'tool:session-query',
  'tool:goal',
  'plan:policy',
  'plan:status',
  'dsh-clarify:protocol',
])

export function apply(ctx, config = {}) {
  const presetId = typeof config.presetId === 'string' ? config.presetId : DEFAULT_PRESET_ID
  const configured = Array.isArray(config.allowTools) ? config.allowTools : []
  const fixed = new Set([...CORE_TOOLS, ...configured])
  /** @type {Map<object, { dispose: () => void, allow: Set<string> }>} */
  const tracked = new Map()
  let mutating = false

  const warn = (message) => {
    try { ctx.logger?.warn?.(message) } catch {}
  }

  const agentService = () => {
    try { return ctx.get('agents') } catch { return undefined }
  }
  const presetService = () => {
    try { return ctx.get('agentPresets') } catch { return undefined }
  }

  /**
   * Names this Agent inherits before restrictions: global tools plus ancestor
   * scopes (the preset's own registrations and inclusions such as web_search,
   * web_fetch, goal tools and exit_plan_mode). The unscoped view misses the
   * preset scope, so intersecting the whitelist with it would strip every
   * preset-owned tool except CORE_TOOLS.
   */
  const inheritedToolNames = (agent) => {
    try {
      const names = ctx.tools.names?.(agent)
      if (names !== undefined && names.restrictable instanceof Set) return new Set(names.restrictable)
    } catch {}
    // Fallback for hosts without pre-restriction name lookup: the visible view
    // excludes tools masked by an existing restriction, so union it with the
    // restriction currently applied to this Agent to avoid shrinking the set.
    const available = new Set()
    try { for (const tool of ctx.tools.getAll(agent)) available.add(tool.name) } catch {}
    const current = tracked.get(agent)
    if (current !== undefined) for (const name of current.allow) available.add(name)
    return available
  }

  /** Fixed whitelist intersected with tools this Agent can inherit right now. */
  const desiredAllow = (agent) => {
    const available = inheritedToolNames(agent)
    return [...fixed].filter(name => available.has(name))
  }

  const sameSet = (a, b) => {
    if (a.size !== b.size) return false
    for (const value of a) if (!b.has(value)) return false
    return true
  }

  const mutate = (operation) => {
    const previous = mutating
    mutating = true
    try { return operation() } finally { mutating = previous }
  }

  const applyAgent = (agent) => {
    const desired = desiredAllow(agent)
    const current = tracked.get(agent)
    if (current !== undefined && sameSet(current.allow, new Set(desired))) return

    const old = current
    if (old !== undefined) {
      tracked.delete(agent)
      try { mutate(() => old.dispose()) } catch (error) { warn(`custom-minimal: could not release old restriction: ${String(error)}`) }
    }

    try {
      const dispose = mutate(() => agent.ctx.tools.restrict({ allow: desired }))
      tracked.set(agent, { dispose, allow: new Set(desired) })
    } catch (error) {
      let restored = false
      if (old !== undefined) {
        try {
          const dispose = mutate(() => agent.ctx.tools.restrict({ allow: [...old.allow] }))
          tracked.set(agent, { dispose, allow: old.allow })
          restored = true
        } catch (restoreError) {
          warn(`custom-minimal: could not restore previous restriction: ${String(restoreError)}`)
        }
      }
      if (!restored) {
        // Fail closed: keep the Agent tool-less until the next successful sync.
        try {
          const dispose = mutate(() => agent.ctx.tools.restrict({ allow: [] }))
          tracked.set(agent, { dispose, allow: new Set() })
        } catch (fallbackError) {
          warn(`custom-minimal: could not apply fail-closed restriction: ${String(fallbackError)}`)
        }
      }
      throw error
    }
  }

  const releaseAgent = (agent) => {
    const current = tracked.get(agent)
    if (current === undefined) return
    tracked.delete(agent)
    try { mutate(() => current.dispose()) } catch (error) { warn(`custom-minimal: could not release restriction: ${String(error)}`) }
  }

  const isOurs = (agent) => {
    const presets = presetService()
    if (presets === undefined) return false
    try { return presets.composedPreset(agent.ctx) === presetId } catch { return false }
  }

  const syncAll = () => {
    const agents = agentService()
    if (agents === undefined) return
    let live
    try { live = agents.list() } catch (error) { warn(`custom-minimal: could not list agents: ${String(error)}`); return }
    const liveSet = new Set(live)
    for (const agent of [...tracked.keys()]) {
      if (!liveSet.has(agent)) releaseAgent(agent)
    }
    for (const agent of live) {
      if (!isOurs(agent)) {
        releaseAgent(agent)
        continue
      }
      try { applyAgent(agent) } catch (error) { warn(`custom-minimal: could not apply restriction: ${String(error)}`) }
    }
  }

  // Keep the minimal prompt: persona plus guidance owned by whitelisted tools
  // and plan mode. Prepending makes this listener outermost, so it filters
  // after every inner waterfall contribution. Runtime contexts are left to the
  // persona's `includeRuntimeContext: false` (required contexts still apply).
  ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
    const result = await next()
    return {
      ...result,
      sections: (result.sections ?? []).filter(section => KEEP_PROMPT_SECTIONS.has(section.name)),
    }
  }, { prepend: true })

  // Creation is serial: applying here completes before the Agent's first step.
  ctx.on('agent/created', ({ agent }) => {
    applyAgent(agent)
  })
  ctx.on('agent/disposed', ({ agent }) => {
    releaseAgent(agent)
  })
  // Recompute when host tools appear/disappear, including a live preset switch.
  ctx.on('tools/change', () => {
    if (mutating) return
    syncAll()
  })

  // Handle an already-live Agent when this guard plugin loads or reloads.
  syncAll()

  ctx.effect(() => () => {
    for (const agent of [...tracked.keys()]) releaseAgent(agent)
    tracked.clear()
  }, 'custom-minimal: release tool allowlists')
}
