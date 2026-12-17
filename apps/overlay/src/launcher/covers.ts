// The games' art, by the game's id (see `covers/CREDITS.md`). A game without any gets its name.

const files = import.meta.glob<string>('./covers/*.webp', { eager: true, query: '?url', import: 'default' })

type Art = 'hero' | 'portrait' | 'logo'

export const artOf = (gameId: string, art: Art): string | undefined => files[`./covers/${gameId}-${art}.webp`]
