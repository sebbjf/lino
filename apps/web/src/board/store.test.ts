import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { startTextEdit, useBoard } from './store.ts'

const at = { x: 0, y: 0 }
const board = () => useBoard.getState()
const ids = () => board().elements.map((e) => e.id)

beforeEach(() => useBoard.setState({
  elements: [], past: [], future: [], selectedIds: [], readOnly: false, board: {}, colorMeta: {},
  view: { x: 0, y: 0, zoom: 1 },
}))
afterEach(() => vi.unstubAllGlobals())

test('undo and redo discrete actions', () => {
  board().add({ type: 'note', text: 'a', w: 10, h: 10 }, at)
  board().add({ type: 'color', hex: '#000000', w: 10, h: 10 }, at)
  const [a, b] = ids()
  board().remove([a])
  expect(ids()).toEqual([b])
  board().undo()
  expect(ids()).toEqual([a, b])
  board().undo()
  expect(ids()).toEqual([a])
  board().redo()
  board().redo()
  expect(ids()).toEqual([b])
  board().redo() // nothing left: no-op
  expect(ids()).toEqual([b])
})

test('a gesture of many updates undoes as one step', () => {
  board().add({ type: 'note', text: '', w: 10, h: 10 }, at)
  const [id] = ids()
  board().checkpoint()
  for (let x = 1; x <= 50; x++) board().update(id, { x })
  expect(board().elements[0].x).toBe(50)
  board().undo()
  expect(board().elements[0].x).toBe(-5) // back to where add() centred it
})

test('a gesture that changed nothing leaves no empty undo step', () => {
  board().add({ type: 'note', text: '', w: 10, h: 10 }, at)
  board().checkpoint() // e.g. a click that selected without dragging
  board().checkpoint()
  board().undo()
  expect(ids()).toEqual([]) // undid the add, not an empty step
})

test('a bare checkpoint after undo preserves redo', () => {
  const id = board().add({ type: 'note', text: '', w: 10, h: 10 }, at)
  board().undo()
  board().checkpoint()
  board().redo()
  expect(ids()).toEqual([id])
})

test.each([
  { name: 'update', edit: (id: string, value: number) => board().update(id, { rotation: value }) },
  { name: 'moveMany', edit: (id: string, value: number) => board().moveMany({ [id]: { x: value - 5, y: -5 } }) },
  { name: 'restyle', edit: (id: string, value: number) => board().restyle([id], { opacity: 1 - value / 10 }) },
])('$name only clears redo when a checkpointed edit changes an element', ({ edit }) => {
  const id = board().add({ type: 'note', text: '', w: 10, h: 10, opacity: 1 }, at)
  const before = board().elements
  board().checkpoint()
  edit(id, 1)
  board().undo()
  board().checkpoint()
  edit(id, 0)
  expect(board().future).toHaveLength(1)
  edit(id, 2)
  expect(board().future).toHaveLength(0)
  board().undo()
  expect(board().elements).toBe(before)
})

test('background updates preserve redo even after a checkpoint', () => {
  const link = board().add({
    type: 'link', url: 'https://example.com', status: 'loading', title: null,
    image: null, fonts: [], colors: [], missing: [], w: 10, h: 10,
  }, at)
  const image = board().add({ type: 'image', src: '', w: 10, h: 10 }, at)
  const note = board().add({ type: 'note', text: '', w: 10, h: 10 }, at)
  board().remove([image])
  board().undo()
  board().checkpoint()
  board().update(link, { status: 'ok', title: 'Preview' })
  board().update(image, { colors: ['#ff0000'] })
  board().update(note, { h: 20 })
  expect(board().elements).toMatchObject([{ title: 'Preview' }, { colors: ['#ff0000'] }, { h: 20 }])
  board().redo()
  expect(ids()).toEqual([link, note])
})

test('read-only boards reject content and history edits', () => {
  const a = board().add({ type: 'note', text: 'a', w: 10, h: 10 }, at)
  const b = board().add({ type: 'note', text: 'b', w: 10, h: 10 }, { x: 20, y: 20 })
  board().setColorMeta('#000000', { hidden: true })
  board().setBoard({ bg: '#ffffff' })
  board().undo()
  useBoard.setState({ readOnly: true })
  const before = board()
  const step = vi.fn()

  before.checkpoint()
  before.step(step)
  before.undo()
  before.redo()
  before.add({ type: 'note', text: '', w: 10, h: 10 }, at)
  before.update(a, { text: 'changed' })
  before.moveMany({ [a]: { x: 20, y: 20 } })
  before.restyle([a], { opacity: 0.5 })
  before.remove([a])
  before.duplicate([a])
  before.swatchRow(a, ['#ffffff'])
  before.align([a, b], 'top')
  before.distribute([a, b], 'x')
  before.arrange([a, b], 'row')
  before.reorder(a, 'front')
  before.replaceBoard([], {})
  before.setColorMeta('#000000', { name: 'changed' })
  before.restoreHiddenColors()
  before.setBoard({ bg: '#ff0000' })

  expect(step).not.toHaveBeenCalled()
  expect(board()).toBe(before)
})

test('a new action clears redo, and undo drops a deleted selection', () => {
  board().add({ type: 'note', text: '', w: 10, h: 10 }, at)
  const [id] = ids()
  expect(board().selectedIds).toEqual([id])
  board().undo()
  expect(board().selectedIds).toEqual([])
  board().add({ type: 'note', text: '', w: 10, h: 10 }, at)
  expect(board().future).toEqual([])
})

test('toggle selection, group duplicate/remove and align as one undo step', () => {
  const a = board().add({ type: 'note', text: 'a', w: 10, h: 10 }, { x: 5, y: 5 })
  const b = board().add({ type: 'note', text: 'b', w: 10, h: 10 }, { x: 105, y: 45 })
  board().select(a)
  board().select(b, true)
  expect(board().selectedIds).toEqual([a, b])
  board().select(a, true)
  expect(board().selectedIds).toEqual([b])

  board().align([a, b], 'top')
  expect(board().elements.map((e) => e.y)).toEqual([0, 0])
  board().undo()
  expect(board().elements.map((e) => e.y)).toEqual([0, 40])

  board().duplicate([a, b])
  expect(board().elements).toHaveLength(4)
  board().remove(board().selectedIds)
  expect(ids()).toEqual([a, b])
})

test('restyle keeps note-only fields off other elements and keeps unmentioned ones', () => {
  board().add({ type: 'note', text: 'a', w: 10, h: 10 }, at)
  board().add({ type: 'color', hex: '#000000', w: 10, h: 10 }, at)
  const [n, c] = ids()
  board().checkpoint()
  board().restyle([n, c], { bg: '#fff3b0', corner: 'square' })
  board().restyle([n], { opacity: 0.5 })
  const [note, color] = board().elements
  expect(note).toMatchObject({ bg: '#fff3b0', corner: 'square', opacity: 0.5 })
  expect(color).toMatchObject({ corner: 'square' })
  expect(color).not.toHaveProperty('bg')
  board().undo()
  expect(board().elements[0]).not.toHaveProperty('corner')
})

test('copy and paste style resets what the source does not set', () => {
  board().add({ type: 'note', text: 'a', w: 10, h: 10 }, at)
  board().add({ type: 'note', text: 'b', w: 10, h: 10 }, at)
  const [a, b] = ids()
  board().restyle([a], { bg: '#fff3b0', corner: 'round' })
  board().restyle([b], { opacity: 0.5, size: 'lg' })
  board().copyStyle(a)
  board().pasteStyle([b])
  expect(board().elements[1]).toMatchObject({ bg: '#fff3b0', corner: 'round', opacity: undefined, size: undefined })
  board().undo()
  expect(board().elements[1]).toMatchObject({ opacity: 0.5, size: 'lg' })
})

test('messy mode tilts new elements a little', () => {
  useBoard.setState({ board: { messy: true } })
  for (let i = 0; i < 20; i++) board().add({ type: 'note', text: '', w: 10, h: 10 }, at)
  const tilts = board().elements.map((e) => e.rotation)
  expect(tilts.every((r) => Math.abs(r) <= 5)).toBe(true)
  expect(tilts.some((r) => r !== 0)).toBe(true)
  useBoard.setState({ board: {} })
})

test('arrange lays out only the given elements as one undo step', () => {
  board().add({ type: 'note', text: '', w: 100, h: 100 }, { x: 0, y: 0 })
  board().add({ type: 'note', text: '', w: 100, h: 100 }, { x: 10, y: 10 })
  board().add({ type: 'note', text: '', w: 100, h: 100 }, { x: 900, y: 900 })
  const [a, b] = ids()
  board().update(b, { rotation: 30 })
  const before = board().elements
  board().arrange([a, b], 'row')
  const [ea, eb, ec] = board().elements
  expect(eb).toMatchObject({ x: ea.x + 124, y: ea.y, rotation: 0 })
  expect(ec).toBe(before[2])
  board().undo()
  expect(board().elements).toBe(before)
})

test('fan stacks the hand left to right within the same layers', () => {
  for (const x of [500, 0, 900, 300]) board().add({ type: 'note', text: String(x), w: 100, h: 140 }, { x, y: 0 })
  board().add({ type: 'color', hex: '#000000', w: 10, h: 10 }, { x: 2000, y: 2000 })
  const notes = ids().slice(0, 4)
  board().arrange(notes, 'fan')
  const els = board().elements
  const xs = els.slice(0, 4).map((e) => e.x)
  expect(xs).toEqual([...xs].sort((a, b) => a - b))
  expect(els[4].type).toBe('color') // untouched element keeps its layer
})

const swatch = { type: 'color', hex: '#000000', w: 40, h: 40 } as const

test('an empty board places a new element at the viewport center in world coordinates', () => {
  vi.stubGlobal('window', { innerWidth: 800, innerHeight: 600 })
  board().setView({ x: 100, y: -100, zoom: 2 })
  board().add(swatch)
  expect(board().elements[0]).toMatchObject({ x: 130, y: 180 })
})

test('an occupied center places the next element at the nearest free spot with a gap', () => {
  vi.stubGlobal('window', { innerWidth: 800, innerHeight: 600 })
  board().add(swatch)
  board().add(swatch)
  expect(board().elements[1]).toMatchObject({ x: 380, y: 232 })

  board().add(swatch, { x: 400, y: 300 })
  expect(board().elements[2]).toMatchObject({ x: 380, y: 280 })
})

test('placement stays fully in view when the nearest side has too little space', () => {
  vi.stubGlobal('window', { innerWidth: 200, innerHeight: 100 })
  board().add(swatch)
  board().add(swatch)
  expect(board().elements[1]).toMatchObject({ x: 32, y: 30 })
})

test('a full viewport falls back to the original diagonal offset', () => {
  vi.stubGlobal('window', { innerWidth: 40, innerHeight: 40 })
  board().add(swatch)
  board().add(swatch)
  expect(board().elements[1]).toMatchObject({ x: 24, y: 24 })
})

test('a frame underneath leaves the viewport center free', () => {
  vi.stubGlobal('window', { innerWidth: 800, innerHeight: 600 })
  board().add({ type: 'frame', title: '', w: 40, h: 40 })
  board().add(swatch)
  expect(board().elements[1]).toMatchObject({ x: 380, y: 280 })
})

test('swatchRow lays swatches under an element, as wide as it, in one undo step', () => {
  const id = board().add({ type: 'image', src: '', w: 100, h: 50 }, { x: 50, y: 25 })
  board().swatchRow(id, ['#111111', '#222222', '#333333'])
  const row = board().elements.slice(1)
  expect(row.map((e) => [e.x, e.y, e.w])).toEqual([[0, 58, 28], [36, 58, 28], [72, 58, 28]])
  expect(row.at(-1)!.x + row.at(-1)!.w).toBe(100)
  expect(board().selectedIds).toEqual(row.map((e) => e.id))
  board().undo()
  expect(board().elements).toHaveLength(1)
})

test('palette edits and board style undo and redo with the board', () => {
  useBoard.setState({ colorMeta: {}, board: {} })
  board().setColorMeta('#aabbcc', { pinned: true })
  board().setBoard({ bg: '#111111' })
  board().undo()
  expect(board().board).toEqual({})
  expect(board().colorMeta['#aabbcc']).toEqual({ pinned: true })
  board().undo()
  expect(board().colorMeta).toEqual({})
  board().redo()
  board().redo()
  expect(board().board).toEqual({ bg: '#111111' })
  expect(board().colorMeta['#aabbcc']).toEqual({ pinned: true })
})

test('step runs several operations as one undo step, and a new step clears redo', () => {
  board().step(() => {
    for (const text of ['a', 'b', 'c']) board().add({ type: 'note', text, w: 10, h: 10 }, at)
    board().arrange(ids(), 'masonry')
  })
  expect(ids()).toHaveLength(3)
  board().undo()
  expect(ids()).toHaveLength(0)
  board().redo()
  expect(ids()).toHaveLength(3)
  board().undo()
  board().add({ type: 'note', text: 'd', w: 10, h: 10 }, at)
  expect(board().future).toEqual([])
})

test('a coalescing key folds repeated checkpoints within 600 ms into one step', () => {
  vi.useFakeTimers()
  try {
    board().add({ type: 'note', text: '', w: 10, h: 10 }, at)
    const [id] = ids()
    const x0 = board().elements[0].x
    const nudge = () => {
      board().checkpoint('nudge')
      board().update(id, { x: board().elements[0].x + 1 })
    }
    nudge()
    vi.advanceTimersByTime(300)
    nudge()
    vi.advanceTimersByTime(300)
    nudge() // still within 600 ms of the previous one
    vi.advanceTimersByTime(700)
    nudge() // a pause: a new step
    expect(board().elements[0].x).toBe(x0 + 4)
    board().undo()
    expect(board().elements[0].x).toBe(x0 + 3)
    board().undo()
    expect(board().elements[0].x).toBe(x0)
  } finally {
    vi.useRealTimers()
  }
})

test('board style changes of different fields are separate steps, and undoing an import restores the palette', () => {
  vi.useFakeTimers()
  try {
    useBoard.setState({ colorMeta: { '#111111': { pinned: true } }, board: {} })
    board().setBoard({ bg: '#222222' })
    board().setBoard({ pattern: 'grid' }) // right after, but another field
    board().undo()
    expect(board().board).toEqual({ bg: '#222222' })
    board().replaceBoard([], { '#333333': { pinned: true } }, { bg: '#444444' })
    expect(board().colorMeta['#333333']).toEqual({ pinned: true })
    board().undo()
    expect(board().colorMeta).toEqual({ '#111111': { pinned: true } })
    expect(board().board).toEqual({ bg: '#222222' })
  } finally {
    vi.useRealTimers()
  }
})

test('an unchanged text session preserves redo and typing undoes as one step', () => {
  const id = board().add({ type: 'note', text: 'Before', w: 10, h: 10 }, at)
  board().checkpoint()
  board().update(id, { text: 'Redo' })
  board().undo()

  startTextEdit(id)
  board().redo()
  expect(board().elements[0]).toMatchObject({ text: 'Redo' })
  board().undo()

  const edit = startTextEdit(id)
  edit('Before')
  expect(board().future).toHaveLength(1)
  edit('First change')
  edit('Second change')
  expect(board().future).toHaveLength(0)
  board().undo()
  expect(board().elements[0]).toMatchObject({ text: 'Before' })
})
