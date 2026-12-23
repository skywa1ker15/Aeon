import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useStore } from '../../state/store.ts'
import { Button, cx, formatDate } from '../../ui/kit.tsx'
import { getMeasuredSpeed, pause, play, runYears, startSandbox } from '../../worker/client.ts'

/** Years per real second. The last step is more than any device reaches, so it means "as fast as possible". */
export const FULL_SPEED = 10_000
export const SPEEDS = [1, 5, 25, 100, FULL_SPEED] as const
const RUNS = [10, 25, 100, 1000] as const
/** About the age of parents when their children are born. */
const GENERATION = 25
const SEASON = 0.25
type Act = { kind: 'play'; speed: number } | { kind: 'run'; years: number }

export interface Transport {
  sandbox: boolean
  /** Playing at a speed, or running ahead to a fixed year. */
  moving: boolean
  speed: number
  /** Simulated years per real second really reached; null until it has been measured. */
  measured: number | null
  busy: boolean
  problem: string
  /** Performs the action, or first asks to make a private copy when a shared world is shown. */
  request: (act: Act, anchor: HTMLElement) => void
  stop: () => void
  dismiss: () => void
  prompt: ReactNode
}

export function useTransport(): Transport {
  const mode = useStore((s) => s.mode)
  const playing = useStore((s) => s.playback.playing)
  const played = useStore((s) => s.playback.speed)
  const [chosen, setSpeed] = useState(5)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [pending, setPending] = useState<{ act: Act; anchor: HTMLElement } | null>(null)
  const sandbox = mode === 'sandbox'
  // Another panel may have started playback at one of these speeds.
  const speed = playing && (SPEEDS as readonly number[]).includes(played) ? played : chosen
  const moving = sandbox && playing
  const measured = useMeasuredSpeed(moving)

  const perform = async (act: Act): Promise<void> => {
    setProblem('')
    if (act.kind === 'play') { setSpeed(act.speed); play(act.speed); return }
    try { await runYears(act.years) } catch (e) { setProblem(`The run stopped: ${message(e)}`) }
  }
  const start = async (act: Act): Promise<void> => {
    setBusy(true)
    try {
      await startSandbox()
      setPending(null)
      setBusy(false)
      await perform(act)
    } catch (e) {
      setProblem(`The private copy could not start: ${message(e)}`)
      setPending(null)
      setBusy(false)
    }
  }
  return {
    sandbox, moving, speed, measured, busy, problem,
    request: (act, anchor) => { if (sandbox) void perform(act); else { setProblem(''); setPending({ act, anchor }) } },
    stop: () => pause(),
    dismiss: () => setProblem(''),
    prompt: pending && <StartPrompt act={pending.act} anchor={pending.anchor} busy={busy} onStart={() => void start(pending.act)} onClose={() => setPending(null)} />,
  }
}
export const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** The worker counts the seasons it really finished; this reads its figure twice a second. */
function useMeasuredSpeed(moving: boolean): number | null {
  const [value, setValue] = useState<number | null>(null)
  useEffect(() => {
    if (!moving) return
    const timer = setInterval(() => setValue(getMeasuredSpeed() || null), 500)
    return () => { clearInterval(timer); setValue(null) }
  }, [moving])
  return value
}

export function PlayButton({ t, className }: { t: Transport; className?: string }) {
  return t.moving
    ? <Button className={cx('tl-play', className)} onClick={t.stop}>Pause</Button>
    : <Button className={cx('tl-play', className)} tone="main" disabled={t.busy} onClick={(e) => t.request({ kind: 'play', speed: t.speed }, e.currentTarget)}>Play</Button>
}

/** Speed steps, a single season, and fixed runs. */
export function TimeControls({ t }: { t: Transport }) {
  return (
    <>
      <div className="tl-set" role="group" aria-label="Speed in years a second">
        <span className="tl-seg">
          {SPEEDS.map((v) => (
            <button key={v} type="button" aria-pressed={t.speed === v} disabled={t.busy} aria-label={v === FULL_SPEED ? 'As fast as possible' : `${v} ${v === 1 ? 'year' : 'years'} a second`}
              onClick={(e) => t.request({ kind: 'play', speed: v }, e.currentTarget)}>{v === FULL_SPEED ? 'Max' : v}</button>
          ))}
        </span>
        <span className="tl-unit" aria-hidden="true">years a second</span>
      </div>
      <div className="tl-set" role="group" aria-label="Run ahead, then stop">
        <Button className="tl-btn" disabled={t.busy || t.moving} aria-label="Step one season" title="Step one season" onClick={(e) => t.request({ kind: 'run', years: SEASON }, e.currentTarget)}>Step</Button>
        <span className="tl-unit" aria-hidden="true">Run</span>
        <span className="tl-seg">
          {RUNS.map((v) => <button key={v} type="button" disabled={t.busy || t.moving} aria-label={`Run ${v} years${v === GENERATION ? ', about one generation' : ''}, then stop`} title={v === GENERATION ? 'About one generation' : undefined} onClick={(e) => t.request({ kind: 'run', years: v }, e.currentTarget)}>{v.toLocaleString('en')}</button>)}
        </span>
        <span className="tl-unit" aria-hidden="true">years</span>
      </div>
    </>
  )
}

/** Tells the visitor where the simulation will run before anything starts. In the top layer, so no container can clip it. */
function StartPrompt({ act, anchor, busy, onStart, onClose }: { act: Act; anchor: HTMLElement; busy: boolean; onStart: () => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const name = useStore((s) => s.world?.meta.name ?? '')
  const tick = useStore((s) => s.world?.tick ?? 0)
  const replay = useStore((s) => s.mode === 'replay')
  const close = useRef(onClose)
  close.current = onClose
  useLayoutEffect(() => {
    const el = ref.current!, at = anchor.getBoundingClientRect()
    el.showPopover()
    const w = el.offsetWidth
    el.style.left = `${Math.max(12, Math.min(innerWidth - w - 12, at.left + at.width / 2 - w / 2))}px`
    el.style.bottom = `${innerHeight - (anchor.closest('.tl') ?? anchor).getBoundingClientRect().top + 12}px`
    el.querySelector('button')?.focus()
    const onToggle = (e: Event): void => { if ((e as ToggleEvent).newState === 'closed') close.current() }
    el.addEventListener('toggle', onToggle)
    return () => el.removeEventListener('toggle', onToggle)
  }, [anchor])
  const verb = act.kind === 'play' ? (act.speed === FULL_SPEED ? 'Start at full speed' : `Start at ${act.speed} ${act.speed === 1 ? 'year' : 'years'} a second`)
    : act.years === SEASON ? 'Start and step one season' : `Start and run ${act.years.toLocaleString('en')} years`
  return (
    <div ref={ref} popover="auto" className="tl-prompt" role="dialog" aria-labelledby="tl-prompt-title" aria-describedby="tl-prompt-text">
      <h2 id="tl-prompt-title">Run a private copy of {name}</h2>
      <p id="tl-prompt-text">The copy starts from {formatDate(tick).toLowerCase()} and runs in this browser, on your device. The shared world is not changed and keeps its own time.</p>
      {replay && <p>It is a new run, not a replay. It can turn out differently from the recorded history: what the owner did after this moment and later changes to the simulation are not repeated in it.</p>}
      <p>The browser keeps an automatic save while the copy is open. Save it under Worlds to keep it for good.</p>
      <div>
        <Button tone="main" className="tl-btn" disabled={busy} onClick={onStart}>{busy ? 'Copying the world' : verb}</Button>
        <Button tone="quiet" className="tl-btn" onClick={() => ref.current?.hidePopover()}>Not now</Button>
      </div>
    </div>
  )
}
