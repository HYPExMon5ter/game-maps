import { useEffect } from 'react'

/** How long the map is out of sight before its models are let go of: the game being played
 * can use their hundreds of megabytes of graphics memory. */
const MODELS_KEPT_MS = 5 * 60_000

/** Lets go of a view's 3D models while nobody looks at them, and loads them again. */
export function useModelsRest(models: { load(): void; release(): void } | null | undefined, shown: boolean) {
  useEffect(() => {
    if (!models) return
    if (shown) return models.load()
    const id = setTimeout(() => models.release(), MODELS_KEPT_MS)
    return () => clearTimeout(id)
  }, [models, shown])
}
