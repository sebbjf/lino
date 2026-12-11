import type { BoardElement } from '../board/store.ts'
import { normalizeHex } from '../kinds/check.ts'
import { colorsOf } from '../kinds/index.ts'

/** `order` comes from shuffling; colors without one keep board order after those that have one. */
export type ColorMeta = { name?: string; pinned?: boolean; hidden?: boolean; order?: number }
export type PaletteColor = { hex: string; name: string; pinned: boolean }
export { normalizeHex }

/**
 * The board palette: every swatch, link and image colour plus pinned colours, minus removed ones, pinned first.
 * Unnamed colours get `color-N` in palette order.
 */
export function buildPalette(elements: BoardElement[], meta: Record<string, ColorMeta>) {
  const hexes = new Set<string>()
  for (const el of elements) for (const hex of colorsOf(el)) hexes.add(hex)
  for (const [hex, m] of Object.entries(meta)) if (m.pinned) hexes.add(hex)
  const all = [...hexes]
  const visible = all
    .filter((hex) => !meta[hex]?.hidden)
    .map((hex, i) => ({ hex, key: meta[hex]?.order ?? all.length + i }))
    .sort((a, b) => Number(!!meta[b.hex]?.pinned) - Number(!!meta[a.hex]?.pinned) || a.key - b.key)
    .map(({ hex }) => hex)
    .map((hex, i): PaletteColor => ({ hex, name: meta[hex]?.name || `color-${i + 1}`, pinned: !!meta[hex]?.pinned }))
  return { colors: visible, hidden: all.filter((hex) => meta[hex]?.hidden) }
}

/** Random order values for a set of colors (Fisher-Yates), to shuffle the palette. */
export function shuffledOrder(hexes: string[], random = Math.random) {
  const a = [...hexes]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return Object.fromEntries(a.map((hex, i) => [hex, i]))
}

function toHsl(hex: string): [number, number, number] {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  const d = max - min
  if (!d) return [0, 0, l]
  const s = d / (1 - Math.abs(2 * l - 1))
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [(h * 60 + 360) % 360, s, l]
}

function fromHsl(h: number, s: number, l: number) {
  const f = (n: number) => {
    const k = (n + h / 30) % 12
    return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))
  }
  return '#' + [0, 8, 4].map((n) => toHex(Math.round(f(n) * 255))).join('')
}

/** Classic hue rotations of a color: complementary, analogous (±30°) and triad (±120°). */
export function harmonies(hex: string) {
  const h = normalizeHex(hex)
  if (!h) return []
  const [hue, s, l] = toHsl(h)
  const turn = (deg: number) => fromHsl((hue + deg + 360) % 360, s, l)
  return [
    { name: 'Complementary', colors: [turn(180)] },
    { name: 'Analogous', colors: [turn(-30), turn(30)] },
    { name: 'Triad', colors: [turn(-120), turn(120)] },
  ]
}

/** Fonts found on the board's links, deduped case-insensitively, in board order. */
export function boardFonts(elements: BoardElement[]) {
  const fonts = new Map<string, string>()
  for (const el of elements) if (el.type === 'link') for (const f of el.fonts) if (!fonts.has(f.toLowerCase())) fonts.set(f.toLowerCase(), f)
  return [...fonts.values()]
}

const toHex = (n: number) => n.toString(16).padStart(2, '0')

const MIN_OKLAB_DISTANCE = 0.07
const MAX_NEUTRAL_CHROMA = 0.04 // warm and cool greys included
const MIN_ACCENT_CHROMA = 0.08
/** An accent's coverage counts every shade of its hue: in a photo no single shade of a red object covers much. */
const MIN_ACCENT_SHARE = 0.05
const SAME_HUE_COS = 0.9 // about 25 degrees either way
const MIN_ACCENT_ALPHA = 4 * 255

/** sRGB channel (0 to 1) to linear light. */
export const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)

/** sRGB channels (0 to 1) to OKLab (Björn Ottosson's matrices). */
export function toOklab(red: number, green: number, blue: number) {
  const r = linear(red), g = linear(green), b = linear(blue)
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  }
}

function tooClose(x: ReturnType<typeof toOklab>, y: ReturnType<typeof toOklab>) {
  return (x.L - y.L) ** 2 + (x.a - y.a) ** 2 + (x.b - y.b) ** 2 < MIN_OKLAB_DISTANCE ** 2
}

/** Most common distinct colours from 4-bit RGB buckets, weighted by pixel alpha. */
export function dominantColors(data: Uint8ClampedArray, n: number) {
  if (n <= 0) return []
  const buckets = new Map<number, { r: number; g: number; b: number; weight: number }>()
  let totalWeight = 0
  for (let i = 0; i + 3 < data.length; i += 4) {
    const alpha = data[i + 3]
    if (!alpha) continue
    const key = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4)
    const b = buckets.get(key) ?? { r: 0, g: 0, b: 0, weight: 0 }
    b.r += data[i] * alpha
    b.g += data[i + 1] * alpha
    b.b += data[i + 2] * alpha
    b.weight += alpha
    totalWeight += alpha
    buckets.set(key, b)
  }
  // Stable sorting preserves first appearance when coverage ties.
  const candidates = [...buckets.values()].sort((x, y) => y.weight - x.weight).map((b, rank) => {
    const r = Math.round(b.r / b.weight)
    const g = Math.round(b.g / b.weight)
    const blue = Math.round(b.b / b.weight)
    const lab = toOklab(r / 255, g / 255, blue / 255)
    return { hex: '#' + toHex(r) + toHex(g) + toHex(blue), lab, chroma: Math.hypot(lab.a, lab.b), weight: b.weight, rank }
  })
  const picked: typeof candidates = []
  for (const candidate of candidates) {
    if (picked.some((p) => tooClose(p.lab, candidate.lab))) continue
    picked.push(candidate)
    if (picked.length === n) break
  }
  if (picked.length && picked.every((p) => p.chroma <= MAX_NEUTRAL_CHROMA)) {
    const retained = picked.slice(0, -1)
    const vivid = candidates.filter((c) => c.chroma >= MIN_ACCENT_CHROMA)
    const hueWeight = (c: (typeof candidates)[number]) =>
      vivid.reduce((sum, o) => (o.lab.a * c.lab.a + o.lab.b * c.lab.b >= SAME_HUE_COS * o.chroma * c.chroma ? sum + o.weight : sum), 0)
    const accent = vivid.find((c) =>
      hueWeight(c) >= Math.max(MIN_ACCENT_ALPHA, totalWeight * MIN_ACCENT_SHARE) &&
      retained.every((p) => !tooClose(p.lab, c.lab)),
    )
    if (accent) {
      picked[picked.length - 1] = accent
      picked.sort((x, y) => x.rank - y.rank)
    }
  }
  return picked.map((c) => c.hex)
}
