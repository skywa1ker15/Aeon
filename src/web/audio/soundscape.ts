/**
 * Ambience of the living world, entirely synthesised in the browser. No recordings, no downloads.
 *
 *   scene.ts  what can be heard: reads the World and the hour, never the other way round
 *   loops.ts  how each continuous sound is made (wind, rain, sea, insects, voices, machines ...)
 *   shots.ts  how each single sound is made (birds by species, animals by body, thunder, tools, bells ...)
 *   render.ts turns requests into samples, in a worker
 *   mix.ts    the desk: cross-fades, distance, room, volume, limiter
 *   bridge.ts optional link from the 3D view: its passing showers, and the moment lightning strikes
 *
 * Everything is tied to state. Birds and beasts call only when their species lives in this region, a battle is
 * heard only where a present war is fought, a bell needs a temple and bronze or iron. From the globe there is
 * only a quiet hum and a slow chord, which darkens with the share of civilizations at war. A soft chime marks
 * each new event of importance 4 or 5.
 *
 * The audio context is created after the first user gesture, and only while sound is on. It is suspended when
 * the sound is off or the page is hidden, which stops all audio work.
 */
import type { World } from '../../sim/types.ts'
import { getState, subscribe } from '../state/store.ts'
import { heard } from './bridge.ts'
import { Mix } from './mix.ts'
import { createWorkerRenderer } from './render.ts'
import { composeScene, emptyScene, globeScene, readPlace, withWeather } from './scene.ts'
import type { Place, Scene } from './scene.ts'

const STEP_MS = 500
/** Seconds scheduled ahead, so a late timer leaves no hole. */
const AHEAD = 1.2
const CALL_HOURS = [6, 12, 18]

export function startSoundscape(): () => void {
  if (typeof AudioContext === 'undefined') return () => {}
  let ctx: AudioContext | null = null
  let mix: Mix | null = null
  let studio: ReturnType<typeof createWorkerRenderer> | null = null
  let timer = 0, resting = 0, cursor = 0
  let gesture = navigator.userActivation?.hasBeenActive ?? false
  let audio = getState().audio
  let lastFlash = -Infinity, lastCall = -Infinity, lastChime = -Infinity, hour = getState().hour
  let ground: { world: World; rev: number; cell: number; place: Place } | null = null
  /** Events up to here are history, not news. */
  let news: { key: string; tick: number; id: number } | null = null

  const listen = (): Scene => {
    const { world, rev, camera, hour } = getState()
    if (!world) return emptyScene()
    if (camera.level === 'globe') return globeScene(world)
    if (!ground || ground.world !== world || ground.rev !== rev || ground.cell !== camera.cell) ground = { world, rev, cell: camera.cell, place: readPlace(world, camera.cell) }
    return composeScene(withWeather(ground.place, heard.weather), hour)
  }

  /** True when an event of importance 4+ happened after this world came into view. */
  const newsArrived = (): boolean => {
    const { world, mode, replayOf, events } = getState()
    if (!world) return false
    const key = `${mode} ${world.meta.id} ${replayOf?.tick ?? ''}`
    if (news?.key !== key) news = { key, tick: world.tick, id: 0 }
    let found = false
    const seen = news.id
    for (let i = events.length - 1; i >= 0 && events[i]!.id > seen; i--) if (events[i]!.importance >= 4 && events[i]!.tick > news.tick) found = true
    news.id = Math.max(seen, events.at(-1)?.id ?? 0)
    return found
  }

  const step = (): void => {
    if (!ctx || !mix || ctx.state !== 'running') return
    const now = ctx.currentTime, from = Math.max(cursor, now + 0.03), to = now + AHEAD
    if (to <= from) return
    const scene = listen()
    if (now - lastFlash < 120) scene.voices.thunder = 0
    mix.advance(scene, from, to)
    cursor = to
    const h = getState().hour, passed = CALL_HOURS.some((c) => hour < c && h >= c && h - hour < 2)
    hour = h
    if (passed && now - lastCall > 40) { lastCall = now; mix.callHour(from) }
    if (newsArrived() && now - lastChime > 6) { lastChime = now; mix.chime(from) }
  }

  const sync = (): void => {
    audio = getState().audio
    const on = gesture && !audio.muted && audio.volume > 0 && !document.hidden
    if (on) {
      clearTimeout(resting)
      if (!ctx) {
        ctx = new AudioContext({ latencyHint: 'playback' })
        studio = createWorkerRenderer()
        mix = new Mix(ctx, studio.render, Date.now())
      }
      if (ctx.state !== 'running') void ctx.resume().then(step, () => {})
      mix!.setVolume(audio.volume)
      if (!timer) { newsArrived(); timer = window.setInterval(step, STEP_MS); step() }
    } else if (ctx && timer) {
      clearInterval(timer)
      timer = 0
      mix!.setVolume(0)
      resting = window.setTimeout(() => void ctx?.suspend(), 450)
    }
  }

  const onGesture = (): void => { gesture = true; if (ctx?.state !== 'running') sync() }
  const gestures = ['pointerdown', 'pointerup', 'keydown'] as const
  for (const g of gestures) window.addEventListener(g, onGesture, { capture: true, passive: true })
  document.addEventListener('visibilitychange', sync)
  // The store also changes every frame with the hour; only the sound settings matter here.
  const unsubscribe = subscribe(() => { if (getState().audio !== audio) sync() })
  heard.stroke = (metres) => { if (!ctx || !mix || ctx.state !== 'running') return; lastFlash = ctx.currentTime; mix.thunder(ctx.currentTime + 0.02, metres) }
  sync()

  return () => {
    unsubscribe()
    for (const g of gestures) window.removeEventListener(g, onGesture, { capture: true })
    document.removeEventListener('visibilitychange', sync)
    clearInterval(timer)
    clearTimeout(resting)
    heard.stroke = null
    mix?.dispose()
    studio?.close()
    void ctx?.close()
    ctx = null
    mix = null
  }
}
