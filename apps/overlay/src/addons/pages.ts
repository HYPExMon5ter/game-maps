// Which pages the guide panel has, and which one it shows.

import type { LoadedAddon } from './state'
import { entryParts, type GuidePage } from './types'

export interface ShownPage {
  page: GuidePage<unknown>
  /** The data of the first add-on that brings the page. */
  data: unknown
}

/** The pages of the loaded add-ons, each once (pages with the same id are one), those that open
 * entries first. */
export function guidePages(loaded: readonly Pick<LoadedAddon, 'module' | 'data'>[]): ShownPage[] {
  const pages = new Map<string, ShownPage>()
  for (const { module, data } of loaded) for (const page of module.pages ?? []) if (!pages.has(page.id)) pages.set(page.id, { page, data })
  const list = [...pages.values()]
  return [...list.filter((p) => p.page.kinds?.length), ...list.filter((p) => !p.page.kinds?.length)]
}

/** The page to show: the one asked for, else the one that opens the entry's kind, else the first. */
export function pageToShow(pages: readonly ShownPage[], page: string | null, entry: string | null): ShownPage | undefined {
  const kind = entry ? entryParts(entry).kind : null
  return (page ? pages.find((p) => p.page.id === page) : undefined) ?? (kind ? pages.find((p) => p.page.kinds?.includes(kind)) : undefined) ?? pages[0]
}

/** The entry for the page shown: only one of a kind it opens. */
export function entryOnPage(shown: ShownPage | undefined, entry: string | null): string | null {
  return entry && shown?.page.kinds?.includes(entryParts(entry).kind) ? entry : null
}
