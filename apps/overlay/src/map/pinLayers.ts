// The layers of the map that pins are in. Apart from `style.ts`, which makes them: the
// controller's cursor looks for pins as well, and is in the launcher too, which has no map.

export const twinId = (layer: string) => `${layer}-raised`

/** Where pins that gave way to others are drawn. */
export const DOT_LAYERS = ['pin-dots', twinId('pin-dots')]
/** What can be picked on the map, the topmost first. */
export const PIN_LAYERS = ['selected-pin', 'focus-markers', 'pins', ...DOT_LAYERS, 'markers']
