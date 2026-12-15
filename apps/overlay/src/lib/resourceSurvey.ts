/** Only one native survey change at a time. Let an in-flight selection finish
 * before replacing it and discard intermediate clicks or work for an old save. */
export function resourceSurvey(
  apply: (world: string, row: string | null) => Promise<void>,
  report: (error: unknown) => void,
) {
  let latest: { world: string; row: string | null } | null = null
  // The character can be unavailable briefly (e.g. during respawn). Remember
  // which world may still have our slot, even if a queued change is cancelled.
  let issuedIn: string | null = null
  let pending = Promise.resolve()
  return (world: string | null, row: string | null) => {
    if (!world) {
      latest = null
      return pending
    }
    // Don't send a clear on first connection. The player may already have selections.
    if (latest?.world === world && latest.row === row) return pending
    const change = { world, row }
    latest = change
    pending = pending.then(async () => {
      if (latest !== change || (!row && issuedIn !== world)) return
      issuedIn = world
      try {
        await apply(world, row)
        if (!row) issuedIn = null
      } catch (e) {
        if (latest === change) report(e)
      }
    })
    return pending
  }
}
