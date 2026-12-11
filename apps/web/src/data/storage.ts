import { run as idb } from './db.ts'
import { backfillColors } from '../data/image.ts'
import { externalize, IMAGE_ID, sweepImages } from './images.ts'
import { useSettings } from '../board/settings.ts'
import { onLeaveBoard, openSnapshot, parseSnapshot, type Snapshot } from './snapshot.ts'
import { useBoard, type BoardMeta, type ExportPrefs, type View } from '../board/store.ts'
import { canUseFiles, contentChanged, type FileLink } from './fileLink.ts'

// Many local boards: each is stored under its own id ('local' is the original single board), plus an index of names.
const INDEX = 'index'
type Index = { current: string; boards: BoardMeta[] }
// What is stored under a board id: the snapshot plus this device's export preferences. Older records also carry the view.
type Saved = Partial<Snapshot> & { elements: unknown[]; view?: View; exportPrefs?: ExportPrefs }
const EMPTY: Snapshot = { elements: [], colorMeta: {}, board: {} }
const DEFAULT_VIEW: View = { x: 0, y: 0, zoom: 1 }
const run = <T,>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>) => idb('boards', mode, fn)
const read = <T,>(key: string) => run<T | undefined>('readonly', (s) => s.get(key))
const put = (key: string, value: unknown) => run('readwrite', (s) => s.put(value, key))
const del = (key: string) => run('readwrite', (s) => s.delete(key))
const viewKey = (id: string) => `${id}:view`
const fileKey = (id: string) => `${id}:file`
const saveFailed = () => useBoard.getState().notify('Could not save the board in this browser.')

// What is saved, and when. Keys in the 'boards' store: INDEX (names + current board), `<id>` (snapshot + export prefs), `<id>:view` (pan and zoom).
// - on every board change, debounced (and when the tab is hidden): `save` writes the view, changed content and local index edits
// - `<id>:file` keeps a linked file and its dirty status alongside the snapshot
// - when switching away from a board, or creating one: `save` first
// - on opening a board: its images move to the image store once, and the record is rewritten without inline pictures

// ---- Reading ----

const readIndex = () => read<Index>(INDEX)

/**
 * A board record with its view. The view lives in its own record so panning does not rewrite every image; boards saved before
 * that carry it inside the board record, and it is copied to its own record the first time they are read.
 */
async function readBoard(id: string) {
  const saved = await read<Saved>(id)
  let view = await read<View>(viewKey(id))
  if (!view && saved?.view) {
    view = saved.view
    await put(viewKey(id), view).catch(() => {})
  }
  return { saved, view }
}

/** A phone opens a board made on a desktop zoomed to fit, instead of cropped to its top-left. */
const fitsOnPhone = (view: View, count: number) => innerWidth < 700 && count > 0 && view.x === 0 && view.y === 0 && view.zoom === 1

/** Puts a saved board on screen through the snapshot parse (a clean slate for undo and selection). */
async function show(id: string, saved: Saved | undefined, savedView?: View, outgoing?: string) {
  let snap: Snapshot = parseSnapshot(saved ?? EMPTY, true)
  // a board saved with its images inline moves them to the image store the first time it is opened (blobs first, then the record, so a crash keeps the old record whole)
  const moved = await externalize(snap).catch(() => snap)
  if (saved && moved !== snap) {
    snap = moved
    const elements = moved.elements
    await run('readwrite', (s) => {
      const request = s.get(id)
      request.onsuccess = () => {
        if (JSON.stringify(request.result) === JSON.stringify(saved)) s.put({ ...saved, elements }, id)
      }
      return request
    }).catch(() => {})
  }
  const view = savedView ?? DEFAULT_VIEW
  const opened = await openSnapshot(snap, 'new', {
    id,
    view: fitsOnPhone(view, snap.elements.length) ? undefined : view,
    commit: async (apply) => {
      const showClean = () => {
        const boardId = apply()
        if (saved?.exportPrefs) useBoard.setState({ exportPrefs: saved.exportPrefs })
        savedContent = useBoard.getState()
        return boardId
      }
      return outgoing === undefined ? showClean() : saveBeforeOpen(showClean, outgoing)
    },
  })
  if (opened) void backfillColors()
}

// ---- Saving ----

let savedContent = useBoard.getState()
let indexedBoards = savedContent.boards
let indexedCurrent = savedContent.boardId
const contentDirty = (state: typeof savedContent) =>
  state.boardId !== savedContent.boardId || contentChanged(state, savedContent) || state.exportPrefs !== savedContent.exportPrefs

// Keep successful saves and their baselines in order when autosave overlaps a switch.
let pendingSave = Promise.resolve()
function serializeSave<T>(work: () => Promise<T>) {
  const result = pendingSave.then(work)
  pendingSave = result.then(() => {}, () => {})
  return result
}

async function showStored(id: string, outgoing?: string) {
  const { saved, view } = await readBoard(id)
  return show(id, saved, view, outgoing)
}

export async function loadBoard() {
  const index = await readIndex()
  if (index?.boards.length) {
    const current = index.boards.find((b) => b.id === index.current) ?? index.boards[0]
    useBoard.setState({ boards: index.boards })
    await showStored(current.id)
  } else {
    // first run, or a board saved before there were several
    await showStored('local')
  }
  indexedBoards = useBoard.getState().boards
  indexedCurrent = useBoard.getState().boardId
  if (typeof window !== 'undefined' && canUseFiles(window)) {
    const { boards } = useBoard.getState()
    const links = await Promise.all(boards.map(async ({ id }) => [id, await read<FileLink>(fileKey(id))] as const))
    useBoard.setState({ fileLinks: Object.fromEntries(links) })
  }
}

function writeIndex(s: IDBObjectStore, current: string, before: BoardMeta[], after: BoardMeta[]) {
  const request = s.get(INDEX)
  request.onsuccess = () => {
    const stored = (request.result as Index | undefined)?.boards ?? before
    const previous = new Map(before.map((board) => [board.id, board.name]))
    const next = new Map(after.map((board) => [board.id, board]))
    const boards = stored.flatMap((board) => {
      const local = next.get(board.id)
      if (!local && previous.has(board.id)) return []
      return [local && local.name !== previous.get(board.id) ? local : board]
    })
    for (const board of after) {
      if (!previous.has(board.id) && !boards.some((stored) => stored.id === board.id)) boards.push(board)
    }
    s.put({ current, boards } satisfies Index, INDEX)
  }
  return request
}

async function save(forceIndex = false) {
  const state = useBoard.getState()
  const { elements, colorMeta, board, exportPrefs, view, boards, boardId, fileLinks } = state
  const dirty = contentDirty(state)
  const updateIndex = forceIndex || dirty || boards !== indexedBoards || boardId !== indexedCurrent
  try {
    await run('readwrite', (s) => {
      const request = s.put(view, viewKey(boardId))
      if (dirty) {
        const link = fileLinks[boardId]
        if (link) s.put(link, fileKey(boardId))
        s.put({ elements, colorMeta, board, exportPrefs } satisfies Saved, boardId)
      }
      return updateIndex ? writeIndex(s, boardId, indexedBoards, boards) : request
    })
    if (dirty) savedContent = state
    if (updateIndex) {
      indexedBoards = boards
      indexedCurrent = boardId
    }
    return true
  } catch {
    saveFailed()
    return false
  }
}

function saveBeforeOpen(apply: () => string, outgoing = useBoard.getState().boardId) {
  return serializeSave(async () => {
    if (useBoard.getState().boardId !== outgoing) return
    do {
      if (!await save(true)) return
    } while (contentDirty(useBoard.getState()))
    // The dirty check and the swap must run without yielding to another edit.
    return apply()
  })
}

export async function setFileLink(id: string, link: FileLink) {
  const { boards, fileLinks } = useBoard.getState()
  if (!boards.some((b) => b.id === id)) return
  useBoard.setState({ fileLinks: { ...fileLinks, [id]: link } })
  await serializeSave(async () => {
    const state = useBoard.getState()
    if (state.boardId === id && contentDirty(state)) await save()
    else if (state.fileLinks[id]) await put(fileKey(id), state.fileLinks[id]).catch(saveFailed)
  })
}

export async function switchBoard(id: string) {
  const outgoing = useBoard.getState().boardId
  if (id !== outgoing) await showStored(id, outgoing)
}

// Storage owns the outgoing save, and snapshot.ts owns the synchronous swap.
onLeaveBoard(saveBeforeOpen)

/** A new board starts with the pattern and messy mode chosen in Settings. */
export const createBoard = () => {
  const { newPattern, newMessy } = useSettings.getState()
  return openSnapshot({ ...EMPTY, board: { ...(newPattern !== 'dots' && { pattern: newPattern }), ...(newMessy && { messy: true }) } }, 'new')
}

/** Saves a snapshot as a new local board and makes it the current one. Used from the read-only view. */
export async function saveAsLocalBoard(snap: Snapshot, name: string) {
  const id = crypto.randomUUID()
  const external = await externalize(snap)
  const legacy = [{ id: 'local', name: 'My board' }]
  await run('readwrite', (s) => {
    s.put(external satisfies Saved, id)
    return writeIndex(s, id, legacy, [...legacy, { id, name }])
  })
}

/** Only changes the `boards` list in memory: the autosave subscription sees it change and `save` writes the index. */
export function renameBoard(id: string, name: string) {
  const clean = name.trim().slice(0, 60)
  if (!clean) return
  useBoard.setState((s) => ({ boards: s.boards.map((b) => (b.id === id ? { ...b, name: clean } : b)) }))
}

export async function deleteBoard(id: string) {
  return serializeSave(async () => {
    const { boards, boardId } = useBoard.getState()
    const rest = boards.filter((b) => b.id !== id)
    await del(id).catch(() => {})
    await del(viewKey(id)).catch(() => {})
    const fileLinks = { ...useBoard.getState().fileLinks }
    delete fileLinks[id]
    // Never leave the app without a board.
    const remaining = rest.length ? rest : [{ id: crypto.randomUUID(), name: 'My board' }]
    useBoard.setState({ boards: remaining, fileLinks })
    await del(fileKey(id)).catch(saveFailed)
    if (id === boardId) await showStored(remaining[0].id)
  })
}

// ---- Image sweep ----

/**
 * Deletes stored images that no saved board uses. Once per start, after the first board is open: undo history
 * is empty then, and no migration is half done. Gives up if any record cannot be read.
 */
export async function sweepStoredImages() {
  // another open tab may hold images no saved record mentions yet: sweep only when this is the only tab (each tab holds the lock shared for its lifetime)
  const locks = navigator.locks
  if (!locks) return
  await locks.request('lino-sweep', { mode: 'exclusive', ifAvailable: true }, (lock) => (lock ? sweepNow() : undefined))
  void locks.request('lino-sweep', { mode: 'shared' }, () => new Promise(() => {}))
}

/** Stored-image ids that the elements of a record point at; records are untrusted, so anything else is skipped. */
function imageIdsIn(els: unknown): string[] {
  if (!Array.isArray(els)) return []
  return (els as { src?: unknown; image?: unknown }[]).flatMap((e) => [e?.src, e?.image]).filter((v): v is string => typeof v === 'string' && IMAGE_ID.test(v))
}

async function sweepNow() {
  const records = await run<unknown[]>('readonly', (s) => s.getAll())
  const used = new Set(records.flatMap((rec) => imageIdsIn((rec as Partial<Saved> | undefined)?.elements)))
  // the open board too, in case its record could not be rewritten
  for (const id of imageIdsIn(useBoard.getState().elements)) used.add(id)
  await sweepImages(used)
}

// ---- Autosave ----

const SAVE_DELAY_MS = 300
/** What autosave watches; a change to any of them is saved. */
const SAVED_KEYS = ['elements', 'view', 'colorMeta', 'board', 'exportPrefs', 'boards', 'boardId'] as const

let autosaving = false
/** Writes what autosave still has pending; false when that failed. Nothing to do on a shared board or after a failed load, which never save. */
export const flushSaves = async () => !autosaving || serializeSave(() => save())

/** Debounced save on every board change, plus an immediate save when the tab is hidden. */
export function startAutosave() {
  autosaving = true
  let timer: ReturnType<typeof setTimeout> | undefined
  const flush = () => {
    timer = undefined
    void serializeSave(() => save())
  }
  useBoard.subscribe((s, prev) => {
    if (SAVED_KEYS.every((k) => s[k] === prev[k])) return
    const link = s.fileLinks[s.boardId]
    if (link && !link.dirty && contentChanged(s, prev)) {
      useBoard.setState({ fileLinks: { ...s.fileLinks, [s.boardId]: { ...link, dirty: true } } })
    }
    clearTimeout(timer)
    timer = setTimeout(flush, SAVE_DELAY_MS)
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && (timer || contentDirty(useBoard.getState()))) {
      clearTimeout(timer)
      flush()
    }
  })
}
