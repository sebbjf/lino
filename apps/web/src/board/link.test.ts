import { expect, test, vi } from 'vitest'
import { addLink, addLinks, bookmarklet, isImageUrl, sharedUrl } from '../board/link.ts'
import { useBoard } from './store.ts'

test('an unreachable API leaves link details marked missing and shows the offline notice', async () => {
  const previous = useBoard.getState()
  const fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('navigator', { onLine: true })
  try {
    await addLink('https://stripe.com/', { x: 0, y: 0 })
    expect(fetch).toHaveBeenCalledOnce()
    expect(useBoard.getState().elements.at(-1)).toMatchObject({
      url: 'https://stripe.com/',
      status: 'ok',
      missing: ['title', 'image', 'fonts', 'colors'],
    })
    expect(useBoard.getState().notice).toBe('Offline: the link was added without a preview.')
  } finally {
    useBoard.setState(previous)
    vi.unstubAllGlobals()
  }
})

test('sharedUrl accepts only an http(s) URL in ?add=', () => {
  expect(sharedUrl('?add=' + encodeURIComponent('https://a.test/x?y=1'))).toBe('https://a.test/x?y=1')
  expect(sharedUrl('?add=javascript:alert(1)')).toBeNull()
  expect(sharedUrl('?add=')).toBeNull()
  expect(sharedUrl('')).toBeNull()
})

test('isImageUrl looks at the path, not the query', () => {
  expect(isImageUrl('https://a.test/p/cat.JPG?w=1')).toBe(true)
  expect(isImageUrl('https://a.test/cat.avif')).toBe(true)
  expect(isImageUrl('https://a.test/cat.png/page')).toBe(false)
  expect(isImageUrl('https://a.test/?f=cat.png')).toBe(false)
})

test('bookmarklet targets the given origin', () => {
  expect(bookmarklet('https://lino.test')).toContain("'https://lino.test/board/?add='")
})

test('a pasted batch reserves space, fills previews, and undoes together', async () => {
  const previous = useBoard.getState()
  const urls = Array.from({ length: 4 }, (_, i) => 'https://example.com/' + i)
  useBoard.setState({ elements: [], past: [], future: [], readOnly: false, board: {} })
  vi.stubGlobal('window', { innerWidth: 1200, innerHeight: 900 })
  vi.stubGlobal('navigator', { onLine: true })
  const fetch = vi.fn(async () => Response.json({
    title: 'Preview', fonts: [], colors: [], missing: ['image'],
  }))
  vi.stubGlobal('fetch', fetch)
  try {
    addLinks(urls, 2)
    const cards = useBoard.getState().elements
    expect(cards.map((card) => card.type === 'link' && card.url)).toEqual(urls)
    expect(useBoard.getState().notice).toContain('Left out 2')
    for (const [index, card] of cards.entries()) {
      for (const other of cards.slice(index + 1)) {
        expect(Math.abs(card.x - other.x) >= card.w || Math.abs(card.y - other.y) >= 340).toBe(true)
      }
    }
    await vi.waitFor(() => {
      expect(useBoard.getState().elements).toMatchObject(urls.map(() => ({ status: 'ok', title: 'Preview' })))
    })
    expect(fetch).toHaveBeenCalledTimes(4)
    useBoard.getState().undo()
    expect(useBoard.getState().elements).toEqual([])
    useBoard.getState().redo()
    expect(useBoard.getState().elements).toMatchObject(urls.map(() => ({ status: 'ok', title: 'Preview' })))
  } finally {
    useBoard.setState(previous)
    vi.unstubAllGlobals()
  }
})
