import { useEffect, useState } from 'react'

/** Whole seconds until `at` (ms since the epoch); 0 without one. */
export function useSecondsTo(at: number | null | undefined): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!at) return
    const timer = setInterval(() => setNow(Date.now()), 200)
    return () => clearInterval(timer)
  }, [at])
  return at ? Math.max(0, Math.ceil((at - now) / 1000)) : 0
}
