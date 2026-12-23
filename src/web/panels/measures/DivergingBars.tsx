/** Change from a starting value. Bars leave a shared zero line, right for more and left for less. */
export function DivergingBars({ items, format }: { items: { key: string; label: string; value: number }[]; format: (v: number) => string }) {
  const top = Math.max(1e-6, ...items.map((i) => Math.abs(i.value)))
  return (
    <ul className="ms-diverge">
      {items.map((i) => (
        <li key={i.key}>
          <span>{i.label}</span>
          <i aria-hidden="true"><b style={{ [i.value < 0 ? 'right' : 'left']: '50%', width: `${(Math.abs(i.value) / top) * 50}%`, background: i.value < 0 ? 'var(--c2)' : 'var(--c1)' }} /></i>
          <span>{format(i.value)}</span>
        </li>
      ))}
    </ul>
  )
}
