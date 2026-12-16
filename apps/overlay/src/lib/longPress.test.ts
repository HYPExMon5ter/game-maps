import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LONG_PRESS_MS, TOUCH_SLOP, watchLongPress, type PressTip } from './longPress'
import { isTouch } from './touch'

vi.mock('./touch', () => ({ isTouch: vi.fn(() => true) }))

interface Init {
  clientX?: number
  clientY?: number
  button?: number
  pointerId?: number
  pointerType?: string
}

/** Node has no page: events go straight to the window, which is all the long press listens to. */
class PageEvent extends Event {
  over: unknown = null
  readonly at = Date.now()
  constructor(type: string, { clientX = 100, clientY = 100, button = 0, pointerId = 1, pointerType = 'touch' }: Init = {}) {
    super(type, { cancelable: true })
    Object.assign(this, { clientX, clientY, button, pointerId, pointerType })
  }
  override get target() {
    return this.over as EventTarget
  }
  override get timeStamp() {
    return this.at
  }
}

const APP_EVENTS = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'mousedown', 'mouseup', 'click', 'contextmenu']

describe('watchLongPress', () => {
  let page: EventTarget
  let stop: () => void
  /** What got through to the app. */
  let seen: string[]
  let tips: PressTip[]

  const element = ({ menu = false, title, field = false }: { menu?: boolean; title?: string; field?: boolean }) => {
    const el = {
      menu,
      closest: (selector: string) => (selector === '[title]' ? title && { getAttribute: () => title } : field && el),
      dispatchEvent: (e: PageEvent) => send(e, el),
    }
    return el
  }
  const send = (e: PageEvent, over: unknown) => {
    e.over = over
    return page.dispatchEvent(e)
  }
  const map = element({ menu: true })
  const icon = element({ title: 'Settings' })
  const at = (type: string, over: unknown = map, init?: Init) => send(new PageEvent(type, init), over)
  const count = (type: string) => seen.filter((s) => s === type).length

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('MouseEvent', PageEvent)
    vi.stubGlobal('PointerEvent', PageEvent)
    vi.mocked(isTouch).mockReturnValue(true)
    page = new EventTarget()
    seen = []
    tips = []
    stop = watchLongPress(page as Window, (tip) => tips.push(tip))
    for (const type of APP_EVENTS)
      page.addEventListener(type, (e) => {
        seen.push(type)
        if (type === 'contextmenu' && (e.target as unknown as { menu: boolean }).menu) e.preventDefault()
      })
  })
  afterEach(() => {
    stop()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('opens the menu under a finger held still, and ends the drag it had started', () => {
    at('pointerdown')
    vi.advanceTimersByTime(LONG_PRESS_MS - 1)
    expect(count('contextmenu')).toBe(0)
    vi.advanceTimersByTime(1)
    expect(seen).toEqual(['pointerdown', 'contextmenu', 'pointercancel'])
    expect(tips).toEqual([])
  })

  it('shows the name of what has no menu', () => {
    at('pointerdown', icon)
    vi.advanceTimersByTime(LONG_PRESS_MS)
    expect(tips).toEqual([{ text: 'Settings', x: 100, y: 100 }])
  })

  it.each([
    ['a tap', () => at('pointerup')],
    ['a drag', () => at('pointermove', map, { clientX: 100 + TOUCH_SLOP + 1 })],
    ['a second finger', () => at('pointerdown', map, { pointerId: 2 })],
    ['a scroll', () => at('pointercancel')],
  ])('leaves %s alone', (_, then) => {
    at('pointerdown')
    vi.advanceTimersByTime(100)
    then()
    vi.advanceTimersByTime(LONG_PRESS_MS)
    expect(count('contextmenu')).toBe(0)
  })

  it('forgives a finger that trembles', () => {
    at('pointerdown')
    at('pointermove', map, { clientX: 100 + TOUCH_SLOP - 1 })
    vi.advanceTimersByTime(LONG_PRESS_MS)
    expect(count('contextmenu')).toBe(1)
  })

  it('drops what the browser makes of the same press as it ends', () => {
    at('pointerdown')
    vi.advanceTimersByTime(LONG_PRESS_MS)
    at('contextmenu') // Chromium and Windows have a long press of their own.
    at('pointerup')
    seen = []
    // WebKitGTK sends a right click, the others a click.
    at('pointerdown', map, { button: 2, pointerType: 'mouse' })
    for (const type of ['mousedown', 'contextmenu', 'click']) at(type)
    expect(seen).toEqual([])
  })

  it('lets the next tap through', () => {
    at('pointerdown')
    vi.advanceTimersByTime(LONG_PRESS_MS)
    at('pointerup')
    vi.advanceTimersByTime(400)
    seen = []
    for (const type of ['pointerdown', 'pointerup', 'mousedown', 'click']) at(type)
    expect(seen).toEqual(['pointerdown', 'pointerup', 'mousedown', 'click'])
  })

  it('lets a plain tap click', () => {
    for (const type of ['pointerdown', 'pointerup', 'mousedown', 'click']) at(type)
    expect(count('click')).toBe(1)
  })

  it('takes a held mouse for a finger on a touch screen, as a right click', () => {
    at('pointerdown', map, { pointerType: 'mouse' })
    vi.advanceTimersByTime(LONG_PRESS_MS)
    expect(seen).toEqual(['pointerdown', 'mouseup', 'mousedown', 'mouseup', 'contextmenu', 'pointercancel'])
  })

  it('leaves a mouse on a desktop and text fields to themselves', () => {
    at('pointerdown', element({ menu: true, field: true }))
    vi.advanceTimersByTime(LONG_PRESS_MS)
    at('pointerup')
    vi.mocked(isTouch).mockReturnValue(false)
    at('pointerdown', map, { pointerType: 'mouse' })
    vi.advanceTimersByTime(LONG_PRESS_MS)
    expect(count('contextmenu')).toBe(0)
  })
})
