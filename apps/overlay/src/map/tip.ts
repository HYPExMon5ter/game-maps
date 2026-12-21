// The name shown beside the pointer, on the flat map and in the 3D view of the caves. Placed
// directly, as it follows the pointer: hovering never renders anything.

/** Space kept between the name and the edge of the view (CSS pixels). */
const EDGE = 8
const BELOW_POINTER = 18
const ABOVE_POINTER = 12

export interface Tip {
  show(x: number, y: number, text: string): void
  hide(): void
}

/** The tip in the element `ref` holds, kept inside `view`. */
export function hoverTip(ref: { readonly current: HTMLElement | null }, view: HTMLElement): Tip {
  // Writing the same name again would lay the page out again for every move of the pointer:
  // measuring only costs something after a change.
  let shown: string | null = null
  return {
    show(x, y, text) {
      const el = ref.current
      if (!el) return
      if (shown !== text) {
        el.textContent = text
        if (shown === null) el.style.display = 'block'
        shown = text
      }
      const w = el.offsetWidth || 120
      const h = el.offsetHeight || 28
      const left = w / 2 + EDGE
      const cx = Math.min(Math.max(x, left), Math.max(left, view.clientWidth - w / 2 - EDGE))
      const cy = y + BELOW_POINTER + h > view.clientHeight - EDGE ? Math.max(EDGE, y - h - ABOVE_POINTER) : y + BELOW_POINTER
      el.style.transform = `translate3d(${Math.round(cx)}px, ${Math.round(cy)}px, 0) translateX(-50%)`
    },
    hide() {
      if (shown === null) return
      shown = null
      if (ref.current) ref.current.style.display = 'none'
    },
  }
}
