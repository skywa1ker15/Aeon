import { useMemo } from 'react'
import type { World } from '../../../sim/types.ts'
import { ageOf, lookOf } from './model.ts'
import type { Subject } from './model.ts'
import { greyShare, portraitUrl } from './portrait.ts'
import { appearance } from './words.ts'

/** Painted likeness of one person. `face` is a tight crop for lists and the family tree. */
export function Portrait({ w, s, crop = 'bust', className }: { w: World; s: Subject; crop?: 'bust' | 'face'; className?: string }) {
  const src = useMemo(() => portraitUrl(lookOf(w, s), crop), [w, s, crop])
  // A face beside a printed name adds nothing for a screen reader; the large portrait does.
  const alt = crop === 'face' ? '' : `Portrait of ${s.name}. ${appearance(s, greyShare(s.id, ageOf(s, w.tick)))}`
  return <img className={className} src={src} alt={alt} draggable={false} decoding="async" />
}
