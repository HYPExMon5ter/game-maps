/** Sizes in screen pixels. Keep a tracked destination easy to spot even
 * when zoomed out far enough to see the whole cave system. */
export function caveBadgeSize(pixelsPerMeter: number, size: number, focus: number) {
  const scale = Math.min(1.2, Math.max(0.75, 0.68 + pixelsPerMeter * 0.035))
  return {
    badge: 26 * size * scale,
    focused: 26 * Math.min(2, Math.max(1, scale) * size * focus),
    dot: Math.max(6, 9 * size),
  }
}

/** Offer projected pins in priority order. A covered pin remains a clickable
 * dot, without reserving space that could hide another badge. */
export class CaveBadgeLayout {
  #slots: number[] = []

  clear() {
    this.#slots.length = 0
  }

  place(x: number, y: number, pixels: number, focused: boolean): boolean {
    const r = pixels * 0.45
    const slots = this.#slots
    if (!focused) {
      for (let i = 0; i < slots.length; i += 3) {
        const dx = x - slots[i]
        const dy = y - slots[i + 1]
        const radius = r + slots[i + 2]
        if (dx * dx + dy * dy < radius * radius) return false
      }
    }
    slots.push(x, y, r)
    return true
  }
}
