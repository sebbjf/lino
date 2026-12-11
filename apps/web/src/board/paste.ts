import { normalizeHex } from '../palette/colors.ts'
import { asUrl } from './link.ts'

const LINK_LIMIT = 10
const NUMBER = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/

type PasteAction =
  | { type: 'images'; files: File[] }
  | { type: 'color'; hex: string }
  | { type: 'link'; url: string }
  | { type: 'links'; urls: string[]; omitted: number }
  | { type: 'note'; text: string }

function channel(text: string, max: number, percent = false) {
  const hasPercent = text.endsWith('%')
  const number = hasPercent ? text.slice(0, -1) : text
  if (hasPercent !== percent || !NUMBER.test(number)) return NaN
  const value = Number(number)
  return value >= 0 && value <= max ? value : NaN
}

function cssHex(text: string) {
  const match = /^(rgb|hsl)\(([^()]*)\)$/i.exec(text)
  if (!match) return null
  const body = match[2].trim()
  const parts = body.includes(',') ? body.split(',').map((part) => part.trim()) : body.split(/\s+/)
  if (parts.length !== 3) return null

  let rgb: number[]
  if (match[1].toLowerCase() === 'rgb') {
    const percent = parts[0].endsWith('%')
    rgb = parts.map((part) => percent ? channel(part, 100, true) * 255 / 100 : channel(part, 255))
  } else {
    const hue = channel(parts[0].replace(/deg$/i, ''), 360)
    const saturation = channel(parts[1], 100, true) / 100
    const lightness = channel(parts[2], 100, true) / 100
    const amplitude = saturation * Math.min(lightness, 1 - lightness)
    rgb = [0, 8, 4].map((offset) => {
      const k = (offset + hue / 30) % 12
      return 255 * (lightness - amplitude * Math.max(-1, Math.min(k - 3, 9 - k, 1)))
    })
  }
  if (rgb.some(Number.isNaN)) return null
  return '#' + rgb.map((value) => Math.round(value).toString(16).padStart(2, '0')).join('')
}

/** Reads clipboard contents in the order the board handles them. */
export function pasteAction(text: string | undefined, files: Iterable<File>): PasteAction | null {
  const images = [...files].filter((file) => file.type.startsWith('image/'))
  if (images.length) return { type: 'images', files: images }
  const trimmed = text?.trim()
  if (!trimmed) return null
  const hex = trimmed.startsWith('#') || /^(?=[a-f\d]*\d)[a-f\d]{6}$/i.test(trimmed)
    ? normalizeHex(trimmed)
    : cssHex(trimmed)
  if (hex) return { type: 'color', hex }

  const urls = new Set<string>()
  for (const line of trimmed.split(/\r\n?|\n/)) {
    const value = line.trim()
    if (!value) continue
    const url = asUrl(value)
    if (!url) return { type: 'note', text: trimmed }
    urls.add(url)
  }
  if (urls.size === 1) return { type: 'link', url: [...urls][0] }
  return { type: 'links', urls: [...urls].slice(0, LINK_LIMIT), omitted: Math.max(0, urls.size - LINK_LIMIT) }
}
