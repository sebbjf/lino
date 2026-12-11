import { expect, test } from 'vitest'
import type { BoardElement } from '../board/store.ts'
import { pngElements, pngFileName, wrapText } from './png.ts'

const measure = (s: string) => s.length // one unit per character

test('wrapText breaks on words and keeps paragraphs', () => {
  expect(wrapText('aa bb cc dd', 5, measure)).toEqual(['aa bb', 'cc dd'])
  expect(wrapText('one\n\ntwo', 10, measure)).toEqual(['one', '', 'two'])
})

test('wrapText breaks overwide words at grapheme boundaries', () => {
  expect(wrapText('verylongword x', 4, measure)).toEqual(['very', 'long', 'word', 'x'])
  expect(wrapText('ae\u0301b', 1, measure)).toEqual(['a', 'e\u0301', 'b'])
})


test('PNG export uses the whole board without a selection and preserves order for selected elements', () => {
  const box = { x: 0, y: 0, w: 10, h: 10, rotation: 0 }
  const elements: BoardElement[] = [
    { ...box, id: 'inside', type: 'note', text: '', locked: true },
    { ...box, id: 'outside', type: 'note', text: '', x: 200 },
    { ...box, id: 'frame', type: 'frame', title: '', w: 100, h: 100 },
    { ...box, id: 'selected', type: 'note', text: '', x: 150 },
  ]
  expect(pngElements(elements, [])).toEqual(elements)
  expect(pngElements(elements, ['selected', 'inside']).map((el) => el.id)).toEqual(['inside', 'selected'])
  expect(pngElements(elements, ['selected', 'frame']).map((el) => el.id)).toEqual(['inside', 'frame', 'selected'])
  expect(pngElements(elements, ['frame', 'inside']).map((el) => el.id)).toEqual(['inside', 'frame'])
})

test('PNG filenames use the current board slug, a fallback, or a shared board name', () => {
  const boards = [{ id: 'a', name: 'Café Mood Board!' }, { id: 'b', name: '!!!' }]
  expect(pngFileName({ boardId: 'a', boards, readOnly: false })).toBe('cafe-mood-board.png')
  expect(pngFileName({ boardId: 'b', boards, readOnly: false })).toBe('lino-board.png')
  expect(pngFileName({ boardId: 'missing', boards, readOnly: false })).toBe('lino-board.png')
  expect(pngFileName({ boardId: 'a', boards, readOnly: true })).toBe('shared-board.png')
})
