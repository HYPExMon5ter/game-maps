// What The Long Dark's console page shows of its actions: their names in the player's language
// and what each one did, and the recent list. The agent checks every action again; see
// `crates/agent/src/provider/the_long_dark/console.rs` for the commands behind them.

import { t } from '../../i18n'
import type { ConsoleAction, ConsoleStat } from '../../lib/protocol'
import { itemName, type Guide } from './guide'

/** The most of one item added at once (the agent's limit too). */
export const MAX_ITEMS = 100

/** How many actions the recent list keeps. */
export const RECENT_ACTIONS = 12

/** The console's skills as the guide has them, for their names and pictures. */
const SKILLS: Record<string, string> = {
  archery: 'Archery',
  carcass_harvesting: 'CarcassHarvesting',
  cooking: 'Cooking',
  fire_starting: 'Firestarting',
  gunsmithing: 'Gunsmithing',
  ice_fishing: 'IceFishing',
  mending: 'ClothingRepair',
  revolver: 'Revolver',
  rifle: 'Rifle',
}

/** The console's cures as the guide's afflictions. */
const AFFLICTIONS: Record<string, string> = {
  blood_loss: 'BloodLoss',
  broken_rib: 'BrokenRib',
  burns: 'Burns',
  electric_burns: 'BurnsElectric',
  cabin_fever: 'CabinFever',
  dysentery: 'Dysentery',
  food_poisoning: 'FoodPoisioning',
  frostbite: 'Frostbite',
  hypothermia: 'Hypothermia',
  infection: 'Infection',
  infection_risk: 'InfectionRisk',
  intestinal_parasites: 'IntestinalParasites',
  severe_lacerations: 'SevereLacerations',
  sprained_ankle: 'SprainedAnkle',
  sprained_wrist: 'SprainedWrist',
  chemical_poisoning: 'ChemicalPoisoning',
  broken_body: 'BrokenBody',
  diminished_state: 'DiminishedState',
  poor_circulation: 'PoorCirculation',
  sour_stomach: 'SourStomach',
  unsettled_sleep: 'UnsettledSleep',
  weak_constitution: 'WeakConstitution',
  weak_joints: 'WeakJoints',
}

/** `sprained_ankle` as "Sprained ankle", for what has no name. */
function readable(id: string): string {
  const words = id.replace(/_/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function skillName(guide: Guide, id: string): string {
  const skill = guide.skills.get(SKILLS[id] ?? '')
  return skill ? guide.text(skill.name) : readable(id)
}

export function skillIcon(guide: Guide, id: string): string | null {
  return guide.image(guide.skills.get(SKILLS[id] ?? '')?.icon)
}

export function afflictionName(guide: Guide, id: string): string {
  const affliction = guide.afflictions.get(AFFLICTIONS[id] ?? '')
  if (!affliction) return readable(id)
  // The game calls both kinds of burns "Burns".
  return id === 'electric_burns' ? t('{{name}} (electric)', { name: guide.text(affliction.name) }) : guide.text(affliction.name)
}

export function afflictionIcon(guide: Guide, id: string): string | null {
  return guide.image(guide.afflictions.get(AFFLICTIONS[id] ?? '')?.icon)
}

export function statName(stat: ConsoleStat): string {
  switch (stat) {
    case 'condition':
      return t('Condition')
    case 'hunger':
      return t('Hunger')
    case 'thirst':
      return t('Thirst')
    case 'fatigue':
      return t('Fatigue')
    case 'cold':
      return t('Warmth')
  }
}

export function weatherName(id: string): string {
  switch (id) {
    case 'clear':
      return t('Clear sky')
    case 'partly_cloudy':
      return t('Partly cloudy')
    case 'cloudy':
      return t('Cloudy')
    case 'light_fog':
      return t('Light fog')
    case 'dense_fog':
      return t('Dense fog')
    case 'light_snow':
      return t('Light snow')
    case 'heavy_snow':
      return t('Heavy snow')
    case 'blizzard':
      return t('Blizzard')
    case 'clear_aurora':
      return t('Clear, with the aurora')
    default:
      return readable(id)
  }
}

export function animalName(id: string): string {
  switch (id) {
    case 'wolf':
      return t('Wolf')
    case 'timberwolf':
      return t('Timberwolf')
    case 'starving_wolf':
      return t('Starving wolf')
    case 'aurora_wolf':
      return t('Aurora wolf')
    case 'aurora_timberwolf':
      return t('Aurora timberwolf')
    case 'bear':
      return t('Bear')
    case 'aurora_bear':
      return t('Aurora bear')
    case 'cougar':
      return t('Cougar')
    case 'aurora_cougar':
      return t('Aurora cougar')
    case 'moose':
      return t('Moose')
    case 'stag':
      return t('Stag')
    case 'doe':
      return t('Doe')
    case 'rabbit':
      return t('Rabbit')
    case 'ptarmigan':
      return t('Ptarmigan')
    default:
      return readable(id)
  }
}

/** "07:00" */
export const hourText = (hour: number) => `${String(hour).padStart(2, '0')}:00`

/** What an action does, in a line. */
export function describeAction(guide: Guide, action: ConsoleAction): string {
  switch (action.action) {
    case 'status':
      return t('Read the status')
    case 'add_item': {
      const item = itemName(guide, action.item)
      return action.condition === null
        ? t('Add {{count}} × {{item}}', { count: action.count, item })
        : t('Add {{count}} × {{item}} at {{condition}}%', { count: action.count, item, condition: action.condition })
    }
    case 'set_skill':
      return t('{{skill}} to level {{level}}', { skill: skillName(guide, action.skill), level: action.level })
    case 'set_stat':
      return t('{{bar}} to {{percent}}%', { bar: statName(action.stat), percent: Math.round(action.percent) })
    case 'cure':
      return action.affliction === null ? t('Cure every affliction') : t('Cure {{affliction}}', { affliction: afflictionName(guide, action.affliction) })
    case 'set_time':
      return t('Time to {{time}}', { time: hourText(action.hour) })
    case 'set_weather':
      return t('Weather: {{weather}}', { weather: weatherName(action.weather) })
    case 'spawn':
      return t('{{animal}} near you', { animal: animalName(action.animal) })
    case 'reveal_map':
      return t("Reveal the region's map")
  }
}

const key = (action: ConsoleAction) => JSON.stringify(action)

/** `recent` with `action` first. Reading the status isn't kept. */
export function withRecentAction(recent: readonly ConsoleAction[], action: ConsoleAction): ConsoleAction[] {
  if (action.action === 'status') return [...recent]
  return [action, ...recent.filter((a) => key(a) !== key(action))].slice(0, RECENT_ACTIONS)
}

const ACTIONS = new Set(['add_item', 'set_skill', 'set_stat', 'cure', 'set_time', 'set_weather', 'spawn', 'reveal_map'])

/** Whether a saved recent action still has a shape this version runs (settings can be old or
 * edited). The agent checks the rest. */
export function isRecentAction(value: unknown): value is ConsoleAction {
  if (!value || typeof value !== 'object') return false
  const a = value as Record<string, unknown>
  if (typeof a.action !== 'string' || !ACTIONS.has(a.action)) return false
  switch (a.action) {
    case 'add_item':
      return typeof a.item === 'string' && typeof a.count === 'number' && (a.condition === null || typeof a.condition === 'number')
    case 'set_skill':
      return typeof a.skill === 'string' && typeof a.level === 'number'
    case 'set_stat':
      return typeof a.stat === 'string' && typeof a.percent === 'number'
    case 'cure':
      return a.affliction === null || typeof a.affliction === 'string'
    case 'set_time':
      return typeof a.hour === 'number'
    case 'set_weather':
      return typeof a.weather === 'string'
    case 'spawn':
      return typeof a.animal === 'string'
    default:
      return true
  }
}
