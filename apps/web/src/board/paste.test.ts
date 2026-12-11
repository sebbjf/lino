import { expect, test } from 'vitest'
import { pasteAction } from './paste.ts'

const png = new File([], 'one.png', { type: 'image/png' })
const jpeg = new File([], 'two.jpg', { type: 'image/jpeg' })
const pdf = new File([], 'document.pdf', { type: 'application/pdf' })

test('image files take precedence over text and retain their order', () => {
  expect(pasteAction('#abc', [png, pdf, jpeg])).toEqual({ type: 'images', files: [png, jpeg] })
  expect(pasteAction('https://example.com', [png])).toEqual({ type: 'images', files: [png] })
  expect(pasteAction(undefined, [jpeg])).toEqual({ type: 'images', files: [jpeg] })
})

test.each([
  ['  #AbC  ', '#aabbcc'],
  ['#facade', '#facade'],
  ['#123ABC', '#123abc'],
  ['123ABC', '#123abc'],
])('normalizes %s to a color', (text, hex) => {
  expect(pasteAction(text, [pdf])).toEqual({ type: 'color', hex })
})

test('a single HTTP(S) URL becomes a link', () => {
  expect(pasteAction('  HTTPS://Example.COM  ', [pdf])).toEqual({ type: 'link', url: 'https://example.com/' })
  expect(pasteAction('http://example.com/image.png', [])).toEqual({ type: 'link', url: 'http://example.com/image.png' })
})

test.each([
  ['rgb(12 34 56)', '#0c2238'],
  ['rgb(12, 34, 56)', '#0c2238'],
  ['RGB(100% 50% 0%)', '#ff8000'],
  ['hsl(210 50% 40%)', '#336699'],
  ['hsl(360deg, 100%, 50%)', '#ff0000'],
])('converts %s to a swatch', (text, hex) => {
  expect(pasteAction(text, [])).toEqual({ type: 'color', hex })
})

test('pastes distinct URLs in order and ignores blank lines', () => {
  expect(pasteAction(' HTTPS://Example.com\r\n\r\n https://example.com/ \n https://other.test/x ', [])).toEqual({
    type: 'links',
    urls: ['https://example.com/', 'https://other.test/x'],
    omitted: 0,
  })
})

test('caps the number of unique URLs and counts the omitted links', () => {
  const urls = Array.from({ length: 12 }, (_, i) => 'https://example.com/' + i)
  expect(pasteAction([urls[0], ...urls, urls[11]].join('\n'), [])).toEqual({
    type: 'links',
    urls: urls.slice(0, 10),
    omitted: 2,
  })
})

test.each([
  'Dad', 'add', 'facade', 'decade', '123',
  'rgb(256 0 0)', 'rgb(-1 0 0)', 'rgb(101% 0% 0%)', 'rgb(1, 2 3)',
  'rgb(1 2 3 / 1)', 'rgba(1, 2, 3, 1)', 'rgb(1, 2, 3,)', 'rgb(1% 2 3)',
  'hsl(361 50% 40%)', 'hsl(210 50 40%)', 'hsl(210 50% 101%)', 'oklch(0.5 0.1 210)',
  'https://example.com\nordinary text',
])('keeps %j as a note', (text) => {
  expect(pasteAction(text, [])).toEqual({ type: 'note', text })
})

test.each(['  a note\nwith two lines  ', '#abcd', 'http://?', 'https://example.com more text', 'ftp://example.com'])(
  'keeps %j as a trimmed note',
  (text) => {
    expect(pasteAction(text, [pdf])).toEqual({ type: 'note', text: text.trim() })
  },
)

test.each([undefined, '', '  \n\t '])('ignores blank clipboard text %j and non-image files', (text) => {
  expect(pasteAction(text, [])).toBeNull()
  expect(pasteAction(text, [pdf])).toBeNull()
})
