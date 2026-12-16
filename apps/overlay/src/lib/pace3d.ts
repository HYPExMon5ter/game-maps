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
/** Frames until a change shows in the average, and what share of it each frame is. */
const SETTLE = 20
const SHARE = 0.15
/** Frames between two steps back up, and until what didn't work is tried again. */
const CALM = 60
const PATIENCE = 1800

export class Pace {
  /** How many times as far off as at rest a surface may be. */
  coarseness = 1

  #budget = BUDGET
  #drawn = 0
  #average = EASY
  /** Frames since the budget last changed. */
  #since = 0
  /** The budget, what was drawn and the average before a cut that has yet to show that it helps. */
  #trial: { budget: number; drawn: number; average: number } | null = null
  /** Frames left in which no cut is made, as the last one didn't help, and in which the
   * budget stays under `#ceiling`, as it was too much. */
  #patience = 0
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
    this.#average += (Math.min(time, 100) - this.#average) * SHARE
    this.#since++
    this.#patience = Math.max(0, this.#patience - 1)
    this.#careful = Math.max(0, this.#careful - 1)
    if (this.#since < SETTLE) return
    if (this.#trial) {
      // Frames can be late for other reasons: a slow screen, or a game that takes it all.
      const { budget, drawn, average } = this.#trial
      if (this.#average > average * 0.93) {
        this.#change(budget)
        this.#patience = PATIENCE
      } else {
        this.#ceiling = drawn * 0.9
        this.#careful = PATIENCE
      }
      this.#trial = null
    } else if (this.#average > LATE && !this.#patience && this.#budget > LEAST) {
      const drawn = Math.min(this.#budget, this.#drawn)
      this.#trial = { budget: this.#budget, drawn, average: this.#average }
      this.#change(Math.max(LEAST, drawn * 0.7))
    } else if (this.#average < EASY && this.coarseness > 1 && this.#since >= CALM) {
      this.#change(Math.min(this.#budget * 1.15, this.#careful ? Math.max(this.#ceiling, this.#budget) : Infinity))
    }
  }

  /** The camera is still: takes a step towards all the detail there is. Says whether there
   * are more to take. */
  rest(): boolean {
    this.coarseness = Math.max(1, this.coarseness / COARSER)
    return this.coarseness > 1
  }

  #change(budget: number) {
    this.#budget = budget
    this.#since = 0
  }
}
