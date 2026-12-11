import { BlockedError, checkUrl, safeFetch, type Fetcher } from './fetch.ts'

export type LinkData = {
  url: string
  title: string | null
  /** Cover image as a data URL, so the browser can keep it and sample its colours. */
  image: string | null
  fonts: string[]
  colors: string[]
  missing: ('title' | 'image' | 'fonts' | 'colors')[]
}

const PAGE_BYTES = 2_000_000
const CSS_BYTES = 500_000
const IMAGE_BYTES = 3_000_000
const MAX_SHEETS = 8
const TIMEOUT_MS = 8000

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  hellip: '…', copy: '©', reg: '®', trade: '™', laquo: '«', raquo: '»',
  Aacute: 'Á', aacute: 'á', Agrave: 'À', agrave: 'à', Acirc: 'Â', acirc: 'â',
  Atilde: 'Ã', atilde: 'ã', Auml: 'Ä', auml: 'ä', Aring: 'Å', aring: 'å',
  AElig: 'Æ', aelig: 'æ', Ccedil: 'Ç', ccedil: 'ç', Eacute: 'É', eacute: 'é',
  Egrave: 'È', egrave: 'è', Ecirc: 'Ê', ecirc: 'ê', Euml: 'Ë', euml: 'ë',
  Iacute: 'Í', iacute: 'í', Igrave: 'Ì', igrave: 'ì', Icirc: 'Î', icirc: 'î',
  Iuml: 'Ï', iuml: 'ï', Ntilde: 'Ñ', ntilde: 'ñ', Oacute: 'Ó', oacute: 'ó',
  Ograve: 'Ò', ograve: 'ò', Ocirc: 'Ô', ocirc: 'ô', Otilde: 'Õ', otilde: 'õ',
  Ouml: 'Ö', ouml: 'ö', Oslash: 'Ø', oslash: 'ø', OElig: 'Œ', oelig: 'œ',
  Uacute: 'Ú', uacute: 'ú', Ugrave: 'Ù', ugrave: 'ù', Ucirc: 'Û', ucirc: 'û',
  Uuml: 'Ü', uuml: 'ü', Yacute: 'Ý', yacute: 'ý', Yuml: 'Ÿ', yuml: 'ÿ', szlig: 'ß',
}
const decode = (s: string) =>
  s
    .replace(/&#(?:x([0-9a-f]+)|([0-9]+));/gi, (m, hex, decimal) => {
      const code = hex ? parseInt(hex, 16) : Number(decimal)
      return code <= 0x10ffff ? String.fromCodePoint(code) : m
    })
    .replace(/&([a-z]+);/gi, (m, name) => Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : m)
    .replace(/\s+/g, ' ')
    .trim()

function attrs(tag: string) {
  const out: Record<string, string> = {}
  for (const m of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g))
    out[m[1].toLowerCase()] = decode(m[2] ?? m[3] ?? m[4])
  return out
}

const charsetParam = (type: string) => /(?:^|;)\s*charset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^;\s]+))/i.exec(type)?.slice(1).find(Boolean)

function decodeText({ type, body }: { type: string; body: Buffer }, html = false) {
  let charset = charsetParam(type)
  if (!charset && html) {
    for (const [tag] of body.subarray(0, 1024).toString('latin1').matchAll(/<meta\b[^>]*>/gi)) {
      const a = attrs(tag)
      charset = a.charset || (a['http-equiv']?.toLowerCase() === 'content-type' ? charsetParam(a.content ?? '') : undefined)
      if (charset) break
    }
  }
  try {
    return new TextDecoder(charset).decode(body)
  } catch {
    return new TextDecoder().decode(body)
  }
}

const resolve = (href: string | undefined, base: URL) => {
  try {
    return href ? new URL(href, base) : null
  } catch {
    return null
  }
}

/** Title, cover, theme colour, inline CSS and stylesheet links. Regexes, not a DOM: we only need the head. */
export function parseHtml(html: string, base: URL) {
  const meta: Record<string, string> = {}
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attrs(tag)
    const key = (a.property ?? a.name)?.toLowerCase()
    if (key && a.content && !(key in meta)) meta[key] = a.content
  }
  const sheets: URL[] = []
  for (const [tag] of html.matchAll(/<link\b[^>]*>/gi)) {
    const a = attrs(tag)
    const url = a.rel?.toLowerCase().split(/\s+/).includes('stylesheet') && resolve(a.href, base)
    if (url) sheets.push(url)
  }
  const css = [
    ...[...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]),
    ...[...html.matchAll(/\sstyle\s*=\s*"([^"]*)"/gi)].map((m) => m[1] + ';'),
  ].join('\n')
  const titleTag = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]
  return {
    title: meta['og:title'] || meta['twitter:title'] || (titleTag && decode(titleTag)) || null,
    image: resolve(meta['og:image'] || meta['twitter:image'] || meta['og:image:url'], base),
    themeColor: meta['theme-color'] ?? null,
    css,
    sheets,
  }
}

// Generic families and system-font aliases: they say nothing about the design.
const GENERIC = new Set([
  ...'serif sans-serif monospace cursive fantasy system-ui ui-sans-serif ui-serif ui-monospace ui-rounded emoji math fangsong'.split(' '),
  ...'inherit initial unset revert revert-layer -apple-system blinkmacsystemfont'.split(' '),
  ...['segoe ui', 'apple color emoji', 'segoe ui emoji', 'segoe ui symbol', 'noto color emoji'],
])

/** First family of every font-family declaration, most used first, generics dropped. */
export function findFonts(css: string, limit = 4) {
  // design systems put the stack in a custom property: font-family: var(--font-sans)
  const vars = new Map<string, string>()
  for (const m of css.matchAll(/(--[\w-]+)\s*:\s*([^;}{]+)/g)) if (!vars.has(m[1])) vars.set(m[1], m[2])
  const first = (value: string, depth = 0): string => {
    const name = value.split(',')[0].trim()
    const v = /^var\(\s*(--[\w-]+)/.exec(name)?.[1]
    return v && vars.has(v) && depth < 3 ? first(vars.get(v)!, depth + 1) : name
  }
  const counts = new Map<string, { name: string; n: number }>()
  for (const m of css.matchAll(/font-family\s*:\s*([^;}{!]+)/gi)) {
    const name = first(m[1]).replace(/^["']|["']$/g, '').trim()
    const key = name.toLowerCase()
    if (!name || name.startsWith('var(') || GENERIC.has(key) || name.length > 60) continue
    const c = counts.get(key) ?? { name, n: 0 }
    c.n++
    counts.set(key, c)
  }
  return [...counts.values()].sort((a, b) => b.n - a.n).slice(0, limit).map((c) => c.name)
}

const hex2 = (n: number) => Math.min(255, n).toString(16).padStart(2, '0')

/** Hex and rgb() colours, most used first; pure white and black are left out as noise. */
export function findColors(css: string, limit = 6) {
  const counts = new Map<string, number>()
  const bump = (hex: string) => counts.set(hex, (counts.get(hex) ?? 0) + 1)
  const values = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?:^|[;{}])\s*[\w-]+\s*:\s*([^;{}]*)(?=[;}]|$)/g)]
    .map((m) => m[1].replace(/url\([^)]*\)|"[^"]*"|'[^']*'/gi, ''))
    .join(';')
  for (const m of values.matchAll(/#([0-9a-f]{3,8})(?![\w-])/gi)) {
    const h = m[1].toLowerCase()
    if (h.length === 3 || h.length === 4) bump('#' + [...h.slice(0, 3)].map((c) => c + c).join(''))
    else if (h.length === 6 || h.length === 8) bump('#' + h.slice(0, 6))
  }
  for (const m of values.matchAll(/rgba?\(\s*(\d*\.?\d+%?)[\s,]+(\d*\.?\d+%?)[\s,]+(\d*\.?\d+%?)(?=\s*[,/)])/gi))
    bump('#' + m.slice(1).map((n) => hex2(Math.round(n.endsWith('%') ? (parseFloat(n) / 100) * 255 : Number(n)))).join(''))
  counts.delete('#ffffff')
  counts.delete('#000000')
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([hex]) => hex)
}

const toDataUrl = (r: { type: string; body: Buffer }) =>
  /^image\//.test(r.type) ? `data:${r.type.split(';')[0]};base64,${r.body.toString('base64')}` : null

/** Reads a page and returns what it could find; parts that fail are listed in `missing`, not thrown. */
export async function readLink(raw: string, fetcher: Fetcher = safeFetch): Promise<LinkData> {
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  const page = await fetcher(checkUrl(raw), { maxBytes: PAGE_BYTES, accept: 'text/html,application/xhtml+xml', signal, truncate: true })
  if (!/html/i.test(page.type)) throw new BlockedError('That link is not a web page.')
  const parsed = parseHtml(decodeText(page, true), page.url)

  const fetchSheet = (url: URL) => fetcher(url, { maxBytes: CSS_BYTES, accept: 'text/css', signal })
  const fetchImage = (url: URL) =>
    fetcher(url, { maxBytes: IMAGE_BYTES, accept: 'image/*', signal }).then(toDataUrl, () => null)

  const [sheets, image] = await Promise.all([
    Promise.allSettled(parsed.sheets.slice(0, MAX_SHEETS).map(fetchSheet)),
    parsed.image ? fetchImage(parsed.image) : null,
  ])
  const sheetCss = sheets.flatMap((s) => (s.status === 'fulfilled' ? [decodeText(s.value)] : []))
  const css = [parsed.css, ...sheetCss].join('\n')

  const themeColors = parsed.themeColor ? findColors('color:' + parsed.themeColor, 1) : []
  const colors = [...new Set([...themeColors, ...findColors(css)])].slice(0, 6)
  const data = { url: page.url.href.length <= 2048 ? page.url.href : raw, title: parsed.title?.slice(0, 500).toWellFormed() ?? null, image, fonts: findFonts(css), colors }
  const missing = (['title', 'image', 'fonts', 'colors'] as const).filter((k) => !data[k]?.length)
  return { ...data, missing }
}
