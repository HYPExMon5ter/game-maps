/**
 * Stops listeners that may still be starting. One that never started has nothing to stop:
 * why it didn't is said where it was started, not again as a rejection nobody handles.
 */
export function unlisten(...listeners: Promise<() => void>[]) {
  for (const listener of listeners) void listener.then((stop) => stop(), () => {})
}
