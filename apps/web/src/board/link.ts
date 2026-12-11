import { readImage } from '../data/image.ts'
import { toId } from '../data/images.ts'
import { ConnectionNeeded, fetchApi } from '../data/apiConnection.ts'
import { useBoard, viewportCenter, type LinkInfo } from './store.ts'

const API = import.meta.env.VITE_API_URL ?? '/api'
const W = 280
const OFFLINE_NOTICE = 'Offline: the link was added without a preview.'

/** A single http(s) URL, the kind of paste that should become a link card. */
export function asUrl(text: string): string | null {
  if (!/^https?:\/\/\S+$/i.test(text)) return null
  try {
    return new URL(text).href
  } catch {
    return null
  }
}

/** The URL a bookmarklet handed over in `?add=`, if it is a plain http(s) URL. */
export function sharedUrl(search: string): string | null {
  const v = new URLSearchParams(search).get('add')
  return v ? asUrl(v) : null
}

/** Whether a URL's path ends in an image extension. */
export const isImageUrl = (url: string) => /\.(png|jpe?g|webp|gif|avif)$/i.test(new URL(url).pathname)

/** The `javascript:` link to drag to the bookmarks bar: opens the current page in the user's Lino board. */
export const bookmarklet = (origin: string) =>
  `javascript:void(window.open('${origin}/board/?add='+encodeURIComponent(location.href),'_blank'))`

/** Adds a loading link card at once, then fills it with what the API could read. The card stays if reading fails. */
export async function addLink(url: string, at?: { x: number; y: number }, offlineNotice = OFFLINE_NOTICE) {
  const { add, update, notify } = useBoard.getState()
  const pending: LinkInfo = { url, title: null, image: null, fonts: [], colors: [], status: 'loading', missing: [] }
  const id = add({ type: 'link', ...pending, w: W, h: 120 }, at)

  try {
    const res = await fetchApi(`${API}/read?url=${encodeURIComponent(url)}`, offlineNotice)
    const data = await res.json().catch(() => ({ error: 'The link reader is not available.' }))
    if (!res.ok) throw new Error(data.error ?? 'Could not read that page.')

    let image: string | null = null
    let h = 140
    let cover: string[] = []
    if (data.image) {
      try {
        const blob = await (await fetch(data.image)).blob()
        const img = await readImage(new File([blob], 'cover', { type: blob.type }))
        image = await toId(img.src).catch(() => img.src)
        h = 140 + Math.min(200, Math.round((W * img.h) / img.w))
        cover = img.colors
      } catch {
        // an unreadable cover is the same as no cover
      }
    }
    const colors = [...new Set([...data.colors, ...cover])].slice(0, 8)
    const missing = (data.missing as string[]).filter((m) => m !== 'colors' || !colors.length)
    if (!image && !missing.includes('image')) missing.push('image')
    update(id, { url: data.url, title: data.title, image, fonts: data.fonts, colors, missing, status: 'ok', h })
  } catch (e) {
    if (e instanceof ConnectionNeeded) {
      update(id, { status: 'ok', missing: ['title', 'image', 'fonts', 'colors'] })
      notify(e.message)
      return
    }
    const msg = e instanceof TypeError ? 'The link reader is not available.' : (e as Error).message
    update(id, { status: 'error', error: msg })
  }
}

/** Adds the loading cards in one undo step. Each preview fills in independently. */
export function addLinks(urls: string[], omitted: number) {
  const { step, view, readOnly, notify } = useBoard.getState()
  if (readOnly || !urls.length) return
  const center = viewportCenter(view)
  const columns = Math.min(3, urls.length)
  const rows = Math.ceil(urls.length / columns)
  const limitNotice = omitted ? `Added ${urls.length} links. Left out ${omitted} due to the 10-link paste limit.` : ''
  const offlineNotice = ['Offline: some link previews are unavailable.', limitNotice].filter(Boolean).join(' ')
  step(() => {
    urls.forEach((url, index) => {
      // Leave space for the tallest cover and the tilt in messy mode.
      void addLink(url, {
        x: center.x + (index % columns - (columns - 1) / 2) * (W + 60),
        y: center.y + (Math.floor(index / columns) - (rows - 1) / 2) * 400,
      }, offlineNotice)
    })
  })
  if (limitNotice) notify(limitNotice)
}
