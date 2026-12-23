import { renderJob } from './render.ts'
import type { Job } from './render.ts'

self.onmessage = (e: MessageEvent<{ id: number; job: Job }>) => {
  const samples = renderJob(e.data.job)
  self.postMessage({ id: e.data.id, samples }, { transfer: samples ? [samples.buffer] : [] })
}
