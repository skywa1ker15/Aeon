import { useMemo } from 'react'
import type { World } from '../../../sim/types.ts'
import { ageOf, lookOf } from './model.ts'
import type { Subject } from './model.ts'
import { greyShare, portraitUrl, silhouetteUrl } from './portrait.ts'
import { appearance } from './words.ts'

/** Painted likeness of one person. `face` is a tight crop for lists and the family tree. */
export function Portrait({ w, s, crop = 'bust', className }: { w: World; s: Subject; crop?: 'bust' | 'face'; className?: string }) {
  const src = useMemo(() => (s.detail ? portraitUrl(lookOf(w, s), crop) : silhouetteUrl(crop)), [w, s, crop])
  // A face beside a printed name adds nothing for a screen reader; the large portrait does.
  const alt = crop === 'face' ? '' : s.detail ? `Portrait of ${s.name}. ${appearance(s, greyShare(s.id, ageOf(s, w.tick)))}` : `Plain outline. How ${s.name} looked was not kept.`
  return <img className={className} src={src} alt={alt} draggable={false} decoding="async" />
}
