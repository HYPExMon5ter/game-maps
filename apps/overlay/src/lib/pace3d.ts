// How much detail the 3D models have while the camera moves, so the map keeps up on any
// machine: it's drawn on the same graphics card as the game. With the camera still they
// have all of it.
//
// A frame may have so many triangles, and what's drawn gets coarser until it does. How many
// comes from how long frames take. When they're late the budget is cut until they aren't, or
// until there's nothing left to cut: if that didn't help either, the triangles weren't why, all
// of them come back, and that's how fast frames come here. A screen of 40 pictures a second, or
// a game held at 30, is found out that way.

/** Triangles a frame may have to begin with, and the fewest it's ever cut down to. */
const BUDGET = 4_000_000
const LEAST = 400_000
/** Fewer than this aren't what makes a frame late. */
const FEW = 800_000
/** How much further off than at rest a surface may be. */
export const COARSEST = 3
/** The most that changes from one frame to the next. */
const COARSER = 1.25
const FINER = 1.05
/** It gets finer again below this share of the budget. A step finer can take up to a third more
 * triangles, as in a view from above, where many copies change their level at once: closer to
 * the budget, the detail would go back and forth. */
const ROOM = 0.75
/** Milliseconds a frame should take: sooner than this only leaves room. Up to `FINE` will do,
 * which is every second picture of a screen that shows 90 a second. */
const GOAL = 1000 / 60
const FINE = 23.5
/** Times as long as they could take at which frames are late, and at which there's room. */
const LATE = 1.25
const EASY = 1.05
/** Frames until a change shows, and how many are then timed together. Both last so many
 * milliseconds at least, as a graphics card that's behind has several frames waiting and
 * hands them out in bursts. */
const SETTLE = 8
const SETTLE_FOR = 300
const TIMED = 20
const TIMED_FOR = 700
/** Longer frames count as this long. */
const LONGEST = 400
/** A step back up of the budget: while none has been too much yet, and after that. */
const BOLD = 1.5
const CAUTIOUS = 1.15
/** Frames between two steps back up, and for how long a budget that was too much is. */
const CALM = 60
const CAREFUL = 1800
/** Frames until cuts that didn't help are tried again: longer each time. */
const PATIENCE = 120
const MOST_PATIENCE = 7200

/** Some frames, on average: how long each took and how many triangles it had. */
interface Timed {
  time: number
  drawn: number
}

export class Pace {
  /** How many times as far off as at rest a surface may be. */
  coarseness = 1

  #budget = BUDGET
  #drawn = 0
  /** How long frames take at best, here and now. */
  #best = GOAL
  /** Frames since the budget last changed, and how long they took. */
  #since = 0
  #sinceTime = 0
  /** The frames being timed together. */
  #frames = 0
  #sum: Timed = { time: 0, drawn: 0 }
  /** The frames timed before these were late too. */
  #late = false
  /** How it was before the first of the cuts being made. */
  #before: (Timed & { budget: number }) | null = null
  /** Frames left in which nothing is cut, as it didn't help, and how many there are if it
   * doesn't the next time. */
  #patience = 0
  #nextPatience = PATIENCE
  /** Frames left in which the budget stays under `#ceiling`, as it was too much. */
  #careful = 0
  #ceiling = Infinity

  /** A frame with the camera moving had this many triangles. */
  drew(triangles: number) {
    this.#drawn = triangles
    const over = triangles / this.#budget
    // Half as many triangles take a surface to be about three times as far off.
    if (over > 1) this.coarseness = Math.min(COARSEST, this.coarseness * Math.min(COARSER, over ** 1.5))
    else if (over < ROOM) this.coarseness = Math.max(1, this.coarseness / FINER)
  }

  /** It took this long (milliseconds) until the next one could be drawn. */
  took(time: number) {
    this.#patience = Math.max(0, this.#patience - 1)
    this.#careful = Math.max(0, this.#careful - 1)
    const settled = this.#since >= SETTLE && this.#sinceTime >= SETTLE_FOR
    this.#since++
    this.#sinceTime += time
    if (!settled) return
    const sum = this.#sum
    sum.time += Math.min(time, LONGEST)
    sum.drawn += this.#drawn
    if (++this.#frames < TIMED || sum.time < TIMED_FOR) return
    const timed = { time: sum.time / this.#frames, drawn: sum.drawn / this.#frames }
    this.#startTiming()
    this.#timed(timed)
  }

  #timed(now: Timed) {
    const wasLate = this.#late
    this.#best = Math.max(GOAL, Math.min(this.#best, now.time))
    this.#late = now.time > Math.max(FINE, this.#best * LATE)
    const drawn = Math.min(this.#budget, now.drawn)
    const more = this.coarseness < COARSEST && drawn > (this.#before ? LEAST : FEW)
    // Once can be a hiccup, or the start of a heavier view: nothing to compare with.
    if (this.#late && more && (this.#before || (wasLate && !this.#patience))) {
      this.#before ??= { ...now, budget: this.#budget }
      this.#change(Math.max(LEAST, drawn * Math.min(0.7, Math.max(0.5, this.#best / now.time))))
    } else if (this.#before) {
      this.#judge(this.#before, now)
    } else if (now.time < this.#best * EASY && this.coarseness > 1 && this.#since >= CALM) {
      const step = this.#ceiling === Infinity ? BOLD : CAUTIOUS
      this.#change(Math.min(this.#budget * step, this.#careful ? Math.max(this.#ceiling, this.#budget) : Infinity))
    }
  }

  /** The cuts are over: frames aren't late any more, or there's nothing left to cut. */
  #judge(before: Timed & { budget: number }, now: Timed) {
    this.#before = null
    // Where the view has become heavier meanwhile, that they're still late says nothing.
    const comparable = now.drawn < before.drawn * 0.85
    if (this.#late && comparable) this.#best = now.time
    if (!this.#late || now.time < before.time * 0.9) {
      this.#ceiling = before.drawn * 0.9
      this.#careful = CAREFUL
      this.#nextPatience = PATIENCE
      return
    }
    this.#change(before.budget)
    this.#patience = this.#nextPatience
    if (comparable) this.#nextPatience = Math.min(MOST_PATIENCE, this.#nextPatience * 4)
  }

  /** The camera is still: takes a step towards all the detail there is. Says whether there
   * are more to take. */
  rest(): boolean {
    this.coarseness = Math.max(1, this.coarseness / COARSER)
    return this.coarseness > 1
  }

  #change(budget: number) {
    this.#budget = budget
    this.#since = this.#sinceTime = 0
    this.#startTiming()
  }

  #startTiming() {
    this.#frames = 0
    this.#sum = { time: 0, drawn: 0 }
  }
}
