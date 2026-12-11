import { layoutInFrame } from './frames.ts'
import { boundsOf, layoutPositions, type Box, type Layout } from './geometry.ts'
import type { BoardElement } from './store.ts'

// Pure placement rules for new and rearranged elements. Which elements may be touched is decided before, in selection.ts.

/** Space between swatches, and between a swatch row and the element above it. */
export const SWATCH_GAP = 8
/** Where a copy lands relative to its source; also how far a repeated toolbar add steps aside. */
export const STEP_OFFSET = 24

/** Finds the nearest in-view position for a box initially centered in the viewport. */
export function placeInViewport(box: Box, elements: BoardElement[], width: number, height: number) {
  const { x, y, w, h } = boundsOf([box])
  const gap = 8
  const minX = x + (w - width) / 2
  const maxX = x + (width - w) / 2
  const minY = y + (h - height) / 2
  const maxY = y + (height - h) / 2
  const blocked = elements.filter((e) => e.type !== 'frame').map((e) => {
    const b = boundsOf([e])
    return { left: b.x - w - gap, right: b.x + b.w + gap, top: b.y - h - gap, bottom: b.y + b.h + gap }
  })

  if (minX <= maxX && minY <= maxY) {
    if (!blocked.some((b) => b.left < x && x < b.right && b.top < y && y < b.bottom)) return box
    // Between obstacle edges, the same vertical gaps are open. Only the center
    // and the edges can be closest. Scan sorted intervals at each x in O(n²).
    blocked.sort((a, b) => a.top - b.top)
    const candidates = [x, minX, maxX, ...blocked.flatMap((b) => [b.left, b.right])]
    let best = { x, y, distance: Infinity }
    for (const cx of candidates) {
      const dx2 = (cx - x) ** 2
      if (cx < minX || cx > maxX || dx2 >= best.distance) continue
      const considerGap = (from: number, to: number) => {
        const low = Math.max(from, minY)
        const high = Math.min(to, maxY)
        if (low > high) return
        const cy = Math.max(low, Math.min(y, high))
        const distance = dx2 + (cy - y) ** 2
        if (distance < best.distance) best = { x: cx, y: cy, distance }
      }
      let end = -Infinity
      for (const b of blocked) {
        if (cx <= b.left || cx >= b.right) continue
        if (end <= b.top) considerGap(end, b.top)
        end = Math.max(end, b.bottom)
      }
      considerGap(end, Infinity)
    }
    if (best.distance < Infinity) return { x: box.x + (best.x - x), y: box.y + (best.y - y) }
  }

  // With no in-view space, use the original centered placement and diagonal offset.
  const occupied = new Set(elements.filter((e) => e.type !== 'frame').map((e) => `${e.x},${e.y}`))
  let fallback = { x: box.x, y: box.y }
  for (let i = 0; i < occupied.size && occupied.has(`${fallback.x},${fallback.y}`); i++) {
    fallback = { x: fallback.x + STEP_OFFSET, y: fallback.y + STEP_OFFSET }
  }
  return fallback
}

/** A row of colour swatches under `el`, as wide as it is. */
export function swatchRowUnder(el: BoardElement, hexes: string[]): BoardElement[] {
  const side = (el.w - SWATCH_GAP * (hexes.length - 1)) / hexes.length
  return hexes.map((hex, i): BoardElement => ({ id: crypto.randomUUID(), type: 'color', hex, x: el.x + i * (side + SWATCH_GAP), y: el.y + el.h + SWATCH_GAP, w: side, h: side, rotation: 0 }))
}

/** Offset copies of `sources`; a copied group becomes a group of its own, not new members of the original. */
export function copiesOf(sources: BoardElement[]): BoardElement[] {
  const groups = new Map<string, string>()
  return sources.map((src) => {
    const copy = { ...src, id: crypto.randomUUID(), x: src.x + STEP_OFFSET, y: src.y + STEP_OFFSET }
    if (src.groupId) copy.groupId = groups.get(src.groupId) ?? groups.set(src.groupId, crypto.randomUUID()).get(src.groupId)
    return copy
  })
}

/** `all` with `els` placed by the layout `mode`. With a `frame`, they are placed within it and it grows if they need room. */
export function arranged(all: BoardElement[], els: BoardElement[], mode: Layout, frame?: BoardElement): BoardElement[] {
  let placed = layoutPositions(els, mode)
  let size: { w: number; h: number } | undefined
  if (frame) ({ placed, size } = layoutInFrame(frame, els, mode))
  const pos = new Map(placed.map((p, i) => [els[i].id, p]))
  let elements = all.map((e) => (pos.has(e.id) ? { ...e, ...pos.get(e.id)! } : e.id === frame?.id ? { ...e, ...size } : e))
  if (mode === 'fan') {
    // stack the hand left to right, each card over the previous one, in the layers these elements already had
    const hand = elements.filter((e) => pos.has(e.id)).sort((a, b) => a.x + a.w / 2 - (b.x + b.w / 2))
    let k = 0
    elements = elements.map((e) => (pos.has(e.id) ? hand[k++] : e))
  }
  return elements
}
