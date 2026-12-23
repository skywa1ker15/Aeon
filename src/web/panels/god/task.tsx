import { useState } from 'react'
import { getState, useStore } from '../../state/store.ts'
import { errorText } from './files.ts'

export interface Task { busy: string; done: string; error: string; run: (busy: string, job: () => Promise<string>) => Promise<void>; say: (done: string) => void; /** Tells how far the running job has come. */ step: (busy: string) => void }
/** Runs one job at a time. `job` returns the sentence that is true once it has succeeded. */
export function useTask(): Task {
  const [state, set] = useState({ busy: '', done: '', error: '' })
  return {
    ...state,
    say: (done) => set({ busy: '', done, error: '' }),
    step: (busy) => set({ busy, done: '', error: '' }),
    async run(busy, job) {
      set({ busy, done: '', error: '' })
      const before = getState().status
      try {
        const done = await job()
        // Loaders may report failure through the store instead of throwing.
        const after = getState()
        if (after.status === 'error' && before !== 'error') throw new Error(after.statusText)
        set({ busy: '', done, error: '' })
      } catch (e) { set({ busy: '', done: '', error: errorText(e) }) }
    },
  }
}
export function TaskLine({ task }: { task: Task }) {
  const progress = useStore((s) => (s.status === 'loading' ? s.statusText : ''))
  return (
    <div className="gw-task" aria-live="polite">
      {task.busy && <p className="k-note">{task.busy}{progress && `: ${progress}`}</p>}
      {task.done && <p>{task.done}</p>}
      {task.error && <p className="gw-bad">{task.error}</p>}
    </div>
  )
}
