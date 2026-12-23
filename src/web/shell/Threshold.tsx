import { useState } from 'react'
import type { FormEvent } from 'react'
import { loadLive } from '../state/data.ts'
import { useStore } from '../state/store.ts'
import { Button, Field } from '../ui/kit.tsx'
import { createSandboxWorld } from '../worker/client.ts'
import { LeftOver } from './PrivateWorld.tsx'

/** A pronounceable seed; the visitor may type any text instead. */
function freshSeed(): string {
  const pick = crypto.getRandomValues(new Uint32Array(7))
  const letters = Array.from({ length: 3 }, (_, i) => 'bdfgklmnprstvz'[pick[i * 2]! % 14]! + 'aeiou'[pick[i * 2 + 1]! % 5]!).join('')
  return `${letters}-${pick[6]! % 1000}`
}

/** Before there is a world to look at: loading, nothing published, or a failure. */
export function Threshold() {
  const status = useStore((s) => s.status)
  const statusText = useStore((s) => s.statusText)
  const [name, setName] = useState('')
  const [seed, setSeed] = useState(freshSeed)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const create = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    setBusy(true)
    setProblem('')
    try { await createSandboxWorld({ name: name.trim() || seed.trim(), seed: seed.trim() }) } catch (err) { setProblem(err instanceof Error ? err.message : String(err)) }
    setBusy(false)
  }
  const waiting = status === 'loading' || busy
  return (
    <main className="sh-threshold">
      <h1 className="sh-mark">AEON</h1>
      <div>
        {status === 'error' && !waiting && <h2>The shared world could not be loaded.</h2>}
        <p className="sh-threshold-status" role="status" data-lead={(status === 'empty' && !waiting) || undefined}>{problem || statusText}</p>
        {status === 'error' && !waiting && <Button onClick={() => void loadLive()}>Try again</Button>}
        {!waiting && <LeftOver className="sh-left" />}
        {!waiting && status !== 'ready' && (
          <form onSubmit={(e) => void create(e)}>
            <p>You can create a private world. It runs in this browser and nobody else sees it. It has the full size of a shared world, and at this size the same seed always makes the same one. Smaller planets, other rules and other rates are offered under Worlds.</p>
            <Field label="Seed"><input required maxLength={80} spellCheck={false} autoComplete="off" value={seed} onChange={(e) => setSeed(e.target.value)} /></Field>
            <Field label="World name, optional"><input maxLength={40} autoComplete="off" placeholder={seed} value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <div className="sh-row"><Button type="submit" tone="main">Create a private world</Button><Button tone="quiet" onClick={() => setSeed(freshSeed())}>Use another seed</Button></div>
          </form>
        )}
      </div>
    </main>
  )
}
