// How much detail the 3D models have while the camera moves, so the map keeps up on any
// machine: it's drawn on the same graphics card as the game. With the camera still they
// have all of it.
//
// A frame may have so many triangles, and what's drawn gets coarser until it does. How many
// comes from how long frames take. All of it goes in small steps with room in between, as a
// map that changes its mind shows.

/** Triangles a frame may have to begin with, and the fewest it's ever cut down to. */
const BUDGET = 4_000_000
const LEAST = 400_000
/** How much further off than at rest a surface may be. */
export const COARSEST = 3
/** The most that changes from one frame to the next. */
const COARSER = 1.25
const FINER = 1.05
/** Milliseconds a frame takes when the map doesn't keep up, and when it does with ease: both
 * are about a screen that shows 60 a second. A faster one only leaves more room. */
const LATE = 21
const EASY = 17.5
/** Frames until a change shows, and how many are then timed together. Both last so many
 * milliseconds at least, as a graphics card that's behind has several frames waiting and
 * hands them out in bursts. */
const SETTLE = 8
const SETTLE_FOR = 300
const TIMED = 20
const TIMED_FOR = 700
/** Longer frames count as this long. */
const LONGEST = 400
/** Frames between two steps back up, and for how long a budget that was too much is. */
const CALM = 60
const CAREFUL = 1800
/** Frames until a cut that didn't help is tried again: longer each time. */
const PATIENCE = 120
const MOST_PATIENCE = 7200

export class Pace {
  /** How many times as far off as at rest a surface may be. */
  coarseness = 1

  #budget = BUDGET
  #drawn = 0
  /** Frames since the budget last changed, and how long they took. */
  #since = 0
  #sinceTime = 0
  /** The frames being timed together: how many, how long they took and what they drew. */
  #timed = { frames: 0, time: 0, drawn: 0 }
  /** The frames timed before these were late too. */
  #late = false
  /** The budget, what was drawn and the time a frame took before a cut that has yet to show
   * that it helps. */
  #trial: { budget: number; drawn: number; time: number } | null = null
  /** Frames left in which no cut is made, as the last one didn't help, and how many there are
   * if the next one doesn't either. */
  #patience = 0
  #nextPatience = PATIENCE
  /** Frames left in which the budget stays under `#ceiling`, as it was too much. */
  #careful = 0
  #ceiling = Infinity

  /** A frame with the camera moving had this many triangles. */
  drew(triangles: number) {
    this.#drawn = triangles
    const over = triangles / this.#budget
    // Half as many triangles take a surface to be about three times as far off. One step finer
    // is still within the budget.
    if (over > 1) this.coarseness = Math.min(COARSEST, this.coarseness * Math.min(COARSER, over ** 1.5))
    else if (over < 0.93) this.coarseness = Math.max(1, this.coarseness / FINER)
  }

  /** It took this long (milliseconds) until the next one could be drawn. */
  took(time: number) {
    this.#patience = Math.max(0, this.#patience - 1)
    this.#careful = Math.max(0, this.#careful - 1)
    const settled = this.#since >= SETTLE && this.#sinceTime >= SETTLE_FOR
    this.#since++
    this.#sinceTime += time
    if (!settled) return
    const timed = this.#timed
    timed.time += Math.min(time, LONGEST)
    timed.drawn += this.#drawn
    timed.frames++
    if (timed.frames < TIMED || timed.time < TIMED_FOR) return
    this.#timed = { frames: 0, time: 0, drawn: 0 }
    this.#timedAll(timed.time / timed.frames, timed.drawn / timed.frames)
  }

  /** The last frames took this long and had this many triangles, on average. */
  #timedAll(time: number, drawn: number) {
    const wasLate = this.#late
    this.#late = time > LATE
    if (this.#trial) this.#judge(this.#trial, time, drawn)
    // Once can be a hiccup, or the start of a heavier view: nothing to compare a cut with.
    else if (this.#late && wasLate && !this.#patience && this.#budget > LEAST && this.coarseness < COARSEST) {
      const within = Math.min(this.#budget, drawn)
      this.#trial = { budget: this.#budget, drawn, time }
      this.#change(Math.max(LEAST, within * Math.min(0.7, Math.max(0.5, EASY / time))))
    } else if (time < EASY && this.coarseness > 1 && this.#since >= CALM) {
      this.#change(Math.min(this.#budget * 1.15, this.#careful ? Math.max(this.#ceiling, this.#budget) : Infinity))
    }
  }

  /** Whether a cut helped. Frames can be late for other reasons: a slow screen, or a game that
   * takes it all. */
  #judge(before: { budget: number; drawn: number; time: number }, time: number, drawn: number) {
    this.#trial = null
    if (time < before.time * 0.93) {
      this.#ceiling = before.drawn * 0.9
      this.#careful = CAREFUL
      this.#nextPatience = PATIENCE
    } else if (drawn < before.drawn * 0.85) {
      this.#change(before.budget)
      this.#patience = this.#nextPatience
      this.#nextPatience = Math.min(MOST_PATIENCE, this.#nextPatience * 4)
    }
    // Otherwise the view has become heavier meanwhile, which says nothing.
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
    this.#timed = { frames: 0, time: 0, drawn: 0 }
  }
}
