/**
 * What only the 3D view knows: the passing weather it draws and the moment lightning flashes.
 * Kept apart from the rest so the view can import it without loading any sound code.
 * Both are optional. Without them rain and wind follow the season of the cell, and storms thunder at random.
 */
export interface HeardWeather { rain: number; wind: number; storm: number }
export const heard: { weather: HeardWeather | null; stroke: ((metres: number) => void) | null } = { weather: null, stroke: null }

/** Hand over the live weather object of the surface view (0..1 values, read twice a second); null when it closes. */
export function hearWeather(weather: HeardWeather | null): void { heard.weather = weather }
/** Call when a stroke is drawn, with its distance. The thunder follows after the real delay, three seconds per kilometre. */
export function lightning(metres: number): void { heard.stroke?.(metres) }
