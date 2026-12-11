import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { importBoardFile } from './boardFile.ts'
import { setBlobStore } from './images.ts'
import { useBoard, type BoardElement } from '../board/store.ts'

// The 'boards' object store, in memory: what storage.ts reads and writes through run().
const mem = new Map<string, unknown>()
let failContent = false
let beforeRead: ((key: string) => Promise<void>) | undefined
let stopAutosave: (() => void) | undefined
vi.mock('./db.ts', () => ({
  run: async (_store: string, _mode: string, fn: (s: unknown) => { result: unknown }) => {
    const requests: Promise<void>[] = []
    const result = fn({
      get: (k: string) => {
        const request = { result: undefined as unknown, onsuccess: undefined as (() => void) | undefined }
        requests.push(Promise.resolve(beforeRead?.(k)).then(() => {
          request.result = structuredClone(mem.get(k))
          request.onsuccess?.()
        }))
        return request
      },
      put: (v: unknown, k: string) => {
        if (k === 'local' && failContent) throw new Error('Disk full')
        mem.set(k, structuredClone(v))
        return { result: k }
      },
      delete: (k: string) => (mem.delete(k), { result: undefined }),
      getAll: () => ({ result: [...mem.values()] }),
    })
    await Promise.all(requests)
    return result.result
  },
}))
const { createBoard, deleteBoard, flushSaves, loadBoard, renameBoard, saveAsLocalBoard, setFileLink, startAutosave, sweepStoredImages, switchBoard } = await import('./storage.ts')

const note = (id: string, text: string) => ({ id, type: 'note', text, x: 0, y: 0, w: 100, h: 50, rotation: 0 }) as BoardElement
const board = () => useBoard.getState()

beforeEach(() => {
  mem.clear()
  failContent = false
  beforeRead = undefined
  vi.stubGlobal('innerWidth', 1200)
  vi.stubGlobal('innerHeight', 800)
  useBoard.setState({ boards: [{ id: 'local', name: 'My board' }], boardId: 'local', fileLinks: {}, elements: [], view: { x: 0, y: 0, zoom: 1 }, readOnly: false, notice: null, exportPrefs: { prefix: '', format: 'hex' } })
})

afterEach(() => {
  stopAutosave?.()
  stopAutosave = undefined
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function autosaveInTest() {
  vi.useFakeTimers()
  vi.stubGlobal('document', { addEventListener: () => {} })
  const subscribe = vi.spyOn(useBoard, 'subscribe')
  startAutosave()
  stopAutosave = subscribe.mock.results[0].value
  subscribe.mockRestore()
}

test('loading an old board moves its view into its own record and opens the current board', async () => {
  mem.set('index', { current: 'b2', boards: [{ id: 'local', name: 'One' }, { id: 'b2', name: 'Two' }] })
  mem.set('b2', { elements: [note('n', 'hi')], colorMeta: {}, board: {}, view: { x: 5, y: 6, zoom: 2 } })
  await loadBoard()
  expect(board().boardId).toBe('b2')
  expect(board().elements.map((e) => e.type === 'note' && e.text)).toEqual(['hi'])
  expect(board().view).toEqual({ x: 5, y: 6, zoom: 2 })
  expect(mem.get('b2:view')).toEqual({ x: 5, y: 6, zoom: 2 })
})

test('switching saves the open board first, then shows the other one', async () => {
  useBoard.setState({ boards: [{ id: 'local', name: 'One' }, { id: 'b2', name: 'Two' }], elements: [note('a', 'mine')] })
  mem.set('b2', { elements: [note('b', 'other')], colorMeta: {}, board: {} })
  await switchBoard('b2')
  expect((mem.get('local') as { elements: BoardElement[] }).elements.map((e) => e.id)).toEqual(['a'])
  expect(mem.get('index')).toMatchObject({ current: 'local' })
  expect(board().boardId).toBe('b2')
  expect(board().elements.map((e) => e.type === 'note' && e.text)).toEqual(['other'])
})

test('saving a shared board locally adds it to the index as the current board', async () => {
  await saveAsLocalBoard({ elements: [note('s', 'shared')], colorMeta: {}, board: {} }, 'From a link')
  const index = mem.get('index') as { current: string; boards: { id: string; name: string }[] }
  expect(index.boards.map((b) => b.name)).toEqual(['My board', 'From a link'])
  expect((mem.get(index.current) as { elements: BoardElement[] }).elements.map((e) => e.id)).toEqual(['s'])
})

test('rename trims and caps the name, and ignores a blank one', () => {
  renameBoard('local', `  ${'x'.repeat(80)}  `)
  expect(board().boards[0].name).toBe('x'.repeat(60))
  renameBoard('local', '   ')
  expect(board().boards[0].name).toBe('x'.repeat(60))
})

test('deleting drops the record, view and file link; deleting the last board leaves a fresh one', async () => {
  mem.set('local', { elements: [] })
  mem.set('local:view', { x: 0, y: 0, zoom: 1 })
  mem.set('local:file', { lastModified: 10, dirty: true })
  await deleteBoard('local')
  expect([...mem.keys()]).toEqual([])
  expect(board().boards).toHaveLength(1)
  expect(board().boards[0].id).not.toBe('local')
  expect(board().boardId).toBe(board().boards[0].id)
})

test('autosave debounces edits and persists a dirty file link only for content changes', async () => {
  await loadBoard()
  autosaveInTest()
  board().setView({ x: 1, y: 2, zoom: 1 })
  board().setView({ x: 3, y: 4, zoom: 1 })
  expect(mem.size).toBe(0)
  await vi.advanceTimersByTimeAsync(300)
  expect([...mem.keys()]).toEqual(['local:view'])
  expect(mem.get('local:view')).toEqual({ x: 3, y: 4, zoom: 1 })
  board().add({ type: 'note', text: 'n', w: 10, h: 10 }, { x: 0, y: 0 })
  await vi.advanceTimersByTimeAsync(300)
  expect([...mem.keys()].sort()).toEqual(['index', 'local', 'local:view'])

  const savedLink = { handle: { kind: 'file', name: 'board.lino.json' }, lastModified: 10, dirty: false }
  mem.set('local:file', savedLink)
  vi.stubGlobal('window', { showOpenFilePicker() {}, showSaveFilePicker() {} })
  await loadBoard()
  expect(board().fileLinks.local).toEqual(savedLink)
  board().setView({ x: 0, y: 0, zoom: 2 })
  await vi.advanceTimersByTimeAsync(300)
  expect(board().fileLinks.local?.dirty).toBe(false)
  expect(mem.get('local:file')).toEqual(savedLink)
  board().add({ type: 'note', text: 'edited', w: 10, h: 10 }, { x: 0, y: 0 })
  expect(board().fileLinks.local?.dirty).toBe(true)
  await vi.advanceTimersByTimeAsync(300)
  expect(mem.get('local:file')).toEqual({ ...savedLink, dirty: true })
  await setFileLink('local', { ...board().fileLinks.local!, lastModified: 20, dirty: false })
  expect(board().fileLinks.local?.dirty).toBe(false)
  expect(mem.get('local:file')).toEqual({ ...savedLink, lastModified: 20 })
})

const twoBoards = [{ id: 'local', name: 'One' }, { id: 'b2', name: 'Two' }]
async function loadTwoBoards() {
  mem.set('index', { current: 'local', boards: twoBoards })
  await loadBoard()
}

test('switching a stale tab preserves remote content and merges only its own index edits', async () => {
  mem.set('local', { elements: [note('a', 'stale')] })
  await loadTwoBoards()
  const latest = { elements: [note('a', 'remote edit')] }
  mem.set('local', latest)
  const remote = { id: 'b3', name: 'Remote addition' }
  const renamed = { id: 'local', name: 'Remote rename' }
  mem.set('index', { current: 'b3', boards: [renamed, twoBoards[1], remote] })
  renameBoard('b2', 'Local rename')
  await switchBoard('b2')
  expect.soft(mem.get('local')).toEqual(latest)
  expect(mem.get('index')).toMatchObject({ boards: [renamed, { id: 'b2', name: 'Local rename' }, remote] })
})

test('failed saves keep the board and undo history, and switching commits edits made during the read', async () => {
  await loadTwoBoards()
  autosaveInTest()
  const addNote = (text: string) => board().add({ type: 'note', text, w: 10, h: 10 }, { x: 0, y: 0 })
  addNote('first edit')
  const history = board().past
  failContent = true
  await switchBoard('b2')
  expect(board().boardId).toBe('local')
  expect(board().past).toBe(history)
  expect(board().notice).toBe('Could not save the board in this browser.')
  await createBoard()
  expect(board().boards).toEqual(twoBoards)
  expect(board().past).toBe(history)

  await vi.advanceTimersByTimeAsync(300)
  failContent = false
  board().setView({ x: 5, y: 0, zoom: 1 })
  await vi.advanceTimersByTimeAsync(300)
  expect(mem.get('local')).toMatchObject({ elements: [{ text: 'first edit' }] })

  beforeRead = async (key) => {
    if (key === 'b2') addNote('edited while loading')
  }
  await switchBoard('b2')
  expect(board().boardId).toBe('b2')
  expect(mem.get('local')).toMatchObject({ elements: [{ text: 'first edit' }, { text: 'edited while loading' }] })
})

test('import opens as new if the empty board changes while the image is being stored', async () => {
  await loadTwoBoards()
  setBlobStore({
    get: async () => undefined,
    put: async () => switchBoard('b2'),
    ids: async () => [],
    delete: async () => {},
  })
  const file = new File([JSON.stringify({
    elements: [{ id: 'pic', type: 'image', src: 'data:image/png;base64,AA==', x: 0, y: 0, w: 10, h: 10 }],
  })], 'import.lino.json')
  const id = await importBoardFile(file)
  expect(id).toBe(board().boardId)
  expect(board().boards).toHaveLength(3)
  expect(board().notice).toContain('Imported as a new board')
})

test('image sweep leaves undoable images alone when Web Locks is unavailable', async () => {
  vi.stubGlobal('navigator', {})
  const remove = vi.fn(async () => {})
  setBlobStore({ get: async () => undefined, put: async () => {}, ids: async () => ['orphan'], delete: remove })
  await sweepStoredImages()
  expect(remove).not.toHaveBeenCalled()
})

test('flushSaves writes a pending edit at once and reports a failed write', async () => {
  await loadBoard()
  autosaveInTest()
  useBoard.setState({ elements: [note('n', 'just typed')] })
  expect(await flushSaves()).toBe(true)
  expect(mem.get('local')).toMatchObject({ elements: [{ text: 'just typed' }] })
  useBoard.setState({ elements: [note('n', 'lost?')] })
  failContent = true
  expect(await flushSaves()).toBe(false)
})
