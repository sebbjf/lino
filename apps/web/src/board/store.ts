import { create } from 'zustand'
import type { FileLink } from '../data/fileLink.ts'
import type { ColorMeta } from '../palette/colors.ts'
import type { Crop } from './crop.ts'
import { expandGroups, frameContents } from './frames.ts'
import { alignOffsets, distributeOffsets, type AlignMode, type Box, type Guide, type Layout } from './geometry.ts'
import { arranged, copiesOf, placeInViewport, swatchRowUnder } from './layout.ts'
import { ownStyleKeys, TYPED_KEYS } from '../kinds/index.ts'
import { MESSY_TILT, type BoardStyle, type ElementStyle, type ImageStyle, type NoteStyle } from './style.ts'

/** `locked`: can't be moved, resized, rotated, edited or deleted until unlocked. `groupId`: elements sharing one are selected together. */
type Base = Box & ElementStyle & { id: string; locked?: boolean; groupId?: string }
export type BoardElement =
  | (Base & { type: 'frame'; title: string })
  | (Base & { type: 'image'; src: string; colors?: string[]; crop?: Crop } & ImageStyle)
  | (Base & { type: 'note'; text: string } & NoteStyle)
  | (Base & { type: 'color'; hex: string })
  | (Base & { type: 'link' } & LinkInfo)

/** Every style field any element type can have; restyle drops the ones a type does not own. */
export type StylePatch = ElementStyle & NoteStyle & ImageStyle
const STYLE_KEYS: (keyof StylePatch)[] = ['corner', 'shadow', 'opacity', 'deco', ...TYPED_KEYS]

/** The part of a style patch an element of this type may take: shared fields always, typed ones only if it owns them. */
function styleFor(type: BoardElement['type'], patch: StylePatch): StylePatch {
  const own = ownStyleKeys(type)
  const fits = (k: keyof StylePatch) => !TYPED_KEYS.includes(k) || own.includes(k)
  return Object.fromEntries(Object.entries(patch).filter(([k]) => fits(k as keyof StylePatch)))
}

/** Ids added in messy mode, so their view plays the drop-in once. */
export const justDropped = new Set<string>()

/** How the palette is written out. `prefix` goes after `--` in CSS variables (Tailwind needs its own namespaces). */
export type ExportPrefs = { prefix: string; format: 'hex' | 'oklch'; scales?: boolean }

export type LinkInfo = {
  url: string
  title: string | null
  image: string | null
  fonts: string[]
  colors: string[]
  status: 'loading' | 'ok' | 'error'
  /** What the page did not give us (title, image, fonts, colors). */
  missing: string[]
  error?: string
}

type DistOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
export type NewElement = DistOmit<BoardElement, 'id' | 'x' | 'y' | 'rotation'>

export type View = { x: number; y: number; zoom: number }
export type BoardMeta = { id: string; name: string }
export type Layer = 'forward' | 'backward' | 'front' | 'back'

type State = {
  /** Every local board (name and id) and the one on screen. The content lives in storage.ts. */
  boards: BoardMeta[]
  boardId: string
  fileLinks: Partial<Record<string, FileLink>>
  elements: BoardElement[] // array order = z-order, last is on top
  /** Selected element ids; the last one is the most recently picked. */
  selectedIds: string[]
  view: View
  notice: string | null
  /** Alignment guides shown while dragging. */
  guides: Guide[]
  /** A shared board opened from a link: view only, nothing is saved. */
  readOnly: boolean
  /** The image being cropped (crop mode), if any. */
  cropId: string | null
  setCropId: (id: string | null) => void
  /** The element asked to open its editor from outside (the Edit command); its view clears it once open. */
  openId: string | null
  setOpenId: (id: string | null) => void
  /** Palette edits keyed by normalized hex. */
  colorMeta: Record<string, ColorMeta>
  setColorMeta: (hex: string, patch: ColorMeta) => void
  restoreHiddenColors: () => void
  /** Canvas background and pattern. */
  board: BoardStyle
  setBoard: (patch: BoardStyle) => void
  exportPrefs: ExportPrefs
  setExportPrefs: (patch: Partial<ExportPrefs>) => void
  // undo history: whole snapshots (elements, palette edits, board style), cheap because unchanged parts are shared
  past: HistoryEntry[]
  future: HistoryEntry[]
  /**
   * Call once at the start of a continuous gesture (drag, typing) so it undoes as one step.
   * With a `key`, a checkpoint less than COALESCE_MS after one with the same key adds no step (a held arrow key).
   */
  checkpoint: (key?: string) => void
  /** Runs several store operations as one undo step. Synchronous. */
  step: (fn: () => void) => void
  undo: () => void
  redo: () => void
  /** Adds an element centered on a world point (defaults to a free spot near the viewport center) and returns its id. */
  add: (el: NewElement, at?: { x: number; y: number }) => string
  /** Does not push history (it runs many times per second in a drag): call checkpoint() first, or run inside step(). */
  update: (id: string, patch: Partial<BoardElement>) => void
  /** Adds a row of colour swatches under an element, as wide as it is, as one undo step. */
  swatchRow: (under: string, hexes: string[]) => void
  /** Applies a style patch to several elements. Does not push history: call checkpoint() first to make it undoable. */
  restyle: (ids: string[], patch: StylePatch) => void
  /** Style copied with copyStyle; unset fields are kept as undefined so pasting resets them. */
  copiedStyle: StylePatch | null
  copyStyle: (id: string) => void
  /** Pastes the copied style as one undo step; fields another type can't have are skipped. */
  pasteStyle: (ids: string[]) => void
  /** Moves several elements to new positions in one state change. Does not push history: call checkpoint() first. */
  moveMany: (pos: Record<string, { x: number; y: number }>) => void
  remove: (ids: string[]) => void
  duplicate: (ids: string[]) => void
  reorder: (id: string, to: Layer) => void
  /** Swaps in another board's elements as one undo step; palette edits are merged (they have no history). */
  replaceBoard: (elements: BoardElement[], colorMeta: Record<string, ColorMeta>, board?: BoardStyle) => void
  align: (ids: string[], mode: AlignMode) => void
  distribute: (ids: string[], axis: 'x' | 'y') => void
  /** Arranges elements into a layout template as one undo step (most templates reset rotation). */
  arrange: (ids: string[], mode: Layout) => void
  /** Selects one element (null clears); `toggle` adds or removes it from the current selection. */
  select: (id: string | null, toggle?: boolean) => void
  selectMany: (ids: string[]) => void
  setView: (view: View) => void
  notify: (msg: string | null) => void
}

export function viewportCenter(view: View) {
  return { x: (window.innerWidth / 2 - view.x) / view.zoom, y: (window.innerHeight / 2 - view.y) / view.zoom }
}

const HISTORY_LIMIT = 100
const COALESCE_MS = 600

export type HistoryEntry = { elements: BoardElement[]; colorMeta: Record<string, ColorMeta>; board: BoardStyle }
type Snap = Pick<State, 'elements' | 'colorMeta' | 'board'>
const entryOf = (s: Snap): HistoryEntry => ({ elements: s.elements, colorMeta: s.colorMeta, board: s.board })
const same = (a: HistoryEntry, s: Snap) => a.elements === s.elements && a.colorMeta === s.colorMeta && a.board === s.board
/** Whether Undo has anything to revert. */
export const hasUndo = (s: Snap & { past: HistoryEntry[] }) => s.past.some((p) => !same(p, s))

let batching = 0 // inside step(): its one entry is already pushed
let lastKey: { key: string; at: number; board: string } | null = null

// Snapshot the current state unless it is already the latest entry (e.g. a click that never moved), or this is part of a step or a burst.
function pushHistory(s: State, key?: string, checkpoint = false) {
  if (batching) return {}
  const now = Date.now()
  const burst = !!key && lastKey?.key === key && lastKey.board === s.boardId && now - lastKey.at < COALESCE_MS // a burst never spans two boards
  lastKey = key ? { key, at: now, board: s.boardId } : null
  const last = s.past.at(-1)
  const redo = checkpoint ? {} : { future: [] }
  if (burst || (last && same(last, s))) return redo
  return { past: [...s.past, entryOf(s)].slice(-HISTORY_LIMIT), ...redo }
}

/** The elements among `ids` (all when omitted) that are not locked: the only ones a command may move, restyle, edit or delete. */
export const unlocked = <T extends { id: string; locked?: boolean }>(els: T[], ids?: string[]) => els.filter((e) => !e.locked && (!ids || ids.includes(e.id)))

function patchElement(e: BoardElement, patch: Partial<BoardElement>): BoardElement {
  return Object.entries(patch).some(([key, value]) => !Object.is(Reflect.get(e, key), value))
    ? { ...e, ...patch } as BoardElement
    : e
}

// These callers enrich existing content without opening an undo step.
function isBackgroundUpdate(e: BoardElement, patch: Partial<BoardElement>) {
  if (e.type === 'link') return 'status' in patch
  return Object.keys(patch).length === 1 && ((e.type === 'image' && 'colors' in patch) || (e.type === 'note' && 'h' in patch))
}

function editElements(s: State, edit: (e: BoardElement) => BoardElement, preserveRedo = false) {
  if (s.readOnly) return s
  const elements = s.elements.map(edit)
  if (elements.every((e, i) => e === s.elements[i])) return s
  return { elements, ...(preserveRedo ? {} : { future: [] }) }
}

function keepSelection(elements: BoardElement[], ids: string[]) {
  return ids.filter((id) => elements.some((e) => e.id === id))
}

/** Applies per-element offsets as one undo step. */
function shift(s: State, ids: string[], offsets: (els: BoardElement[]) => { dx: number; dy: number }[]) {
  if (s.readOnly) return s
  const els = unlocked(s.elements, ids)
  if (els.length < 2) return s
  const by = new Map(offsets(els).map((o, i) => [els[i].id, o]))
  return {
    ...pushHistory(s),
    elements: s.elements.map((e) => {
      const o = by.get(e.id)
      return o && (o.dx || o.dy) ? { ...e, x: e.x + o.dx, y: e.y + o.dy } : e
    }),
  }
}

export const useBoard = create<State>()((set, get) => ({
  boards: [{ id: 'local', name: 'My board' }],
  boardId: 'local',
  fileLinks: {},
  elements: [],
  selectedIds: [],
  view: { x: 0, y: 0, zoom: 1 },
  notice: null,
  readOnly: false,
  cropId: null,
  setCropId: (cropId) => set({ cropId }),
  openId: null,
  setOpenId: (openId) => set({ openId }),
  guides: [],
  colorMeta: {},
  board: {},
  copiedStyle: null,
  exportPrefs: { prefix: '', format: 'hex' },
  past: [],
  future: [],

  checkpoint: (key) => set((s) => s.readOnly ? s : pushHistory(s, typeof key === 'string' ? key : undefined, true)),

  step: (fn) => {
    if (get().readOnly) return
    set((s) => pushHistory(s))
    batching++
    try {
      fn()
    } finally {
      batching--
    }
  },

  undo: () =>
    set((s) => {
      if (s.readOnly) return s
      lastKey = null
      const past = [...s.past]
      while (past.length && same(past.at(-1)!, s)) past.pop()
      const prev = past.pop()
      if (!prev) return { past }
      return { ...prev, past, future: [entryOf(s), ...s.future], selectedIds: keepSelection(prev.elements, s.selectedIds) }
    }),

  redo: () =>
    set((s) => {
      if (s.readOnly) return s
      lastKey = null
      const [next, ...future] = s.future
      if (!next) return s
      return { ...next, future, past: [...s.past, entryOf(s)], selectedIds: keepSelection(next.elements, s.selectedIds) }
    }),

  add: (el, at) => {
    const s = get()
    if (s.readOnly) return ''
    const id = crypto.randomUUID()
    // messy mode: a small random tilt, like something dropped on a table
    const messy = s.board.messy
    const rotation = messy ? Math.round((Math.random() * 2 - 1) * MESSY_TILT * 10) / 10 : 0
    if (messy) justDropped.add(id)
    const c = at ?? viewportCenter(s.view)
    const box = { x: c.x - el.w / 2, y: c.y - el.h / 2, w: el.w, h: el.h, rotation }
    const position = at ? box : placeInViewport(box, s.elements, window.innerWidth / s.view.zoom, window.innerHeight / s.view.zoom)
    const full = { ...el, id, rotation, x: position.x, y: position.y } as BoardElement
    set((s) => ({ ...pushHistory(s), elements: [...s.elements, full], selectedIds: [id] }))
    return id
  },

  swatchRow: (under, hexes) =>
    set((s) => {
      const el = s.elements.find((e) => e.id === under)
      if (s.readOnly || !el || !hexes.length) return s
      const row = swatchRowUnder(el, hexes)
      return { ...pushHistory(s), elements: [...s.elements, ...row], selectedIds: row.map((e) => e.id) }
    }),

  update: (id, patch) =>
    set((s) => {
      const target = s.elements.find((e) => e.id === id)
      if (!target) return s
      return editElements(s, (e) => e === target ? patchElement(e, patch) : e, isBackgroundUpdate(target, patch))
    }),

  restyle: (ids, patch) =>
    set((s) => {
      const editable = new Set(unlocked(s.elements, ids).map((e) => e.id))
      return editElements(s, (e) => editable.has(e.id) ? patchElement(e, styleFor(e.type, patch)) : e)
    }),

  copyStyle: (id) => {
    const el = get().elements.find((e) => e.id === id) as (BoardElement & StylePatch) | undefined
    if (el) set({ copiedStyle: Object.fromEntries(STYLE_KEYS.map((k) => [k, el[k]])) as StylePatch, notice: 'Style copied.' })
  },

  pasteStyle: (ids) => {
    const { copiedStyle, checkpoint, restyle } = get()
    if (!copiedStyle || !ids.length) return
    checkpoint()
    restyle(ids, copiedStyle)
  },

  moveMany: (pos) => set((s) => editElements(s, (e) => pos[e.id] ? patchElement(e, pos[e.id]) : e)),

  remove: (ids) =>
    set((s) => s.readOnly ? s : ({
      ...pushHistory(s),
      elements: s.elements.filter((e) => !ids.includes(e.id)),
      selectedIds: s.selectedIds.filter((id) => !ids.includes(id)),
    })),

  duplicate: (ids) => {
    if (get().readOnly) return
    const copies = copiesOf(get().elements.filter((e) => ids.includes(e.id)))
    if (!copies.length) return
    set((s) => ({ ...pushHistory(s), elements: [...s.elements, ...copies], selectedIds: copies.map((c) => c.id) }))
  },

  replaceBoard: (elements, colorMeta, board) =>
    set((s) => s.readOnly ? s : ({ ...pushHistory(s), elements, selectedIds: [], colorMeta: { ...s.colorMeta, ...colorMeta }, ...(board && { board }) })),

  align: (ids, mode) => set((s) => shift(s, ids, (els) => alignOffsets(els, mode))),
  distribute: (ids, axis) => set((s) => shift(s, ids, (els) => distributeOffsets(els, axis))),

  arrange: (ids, mode) =>
    set((s) => {
      if (s.readOnly) return s
      // one frame alone: arrange what is inside it, within it (the frame grows if the result needs room)
      const only = ids.length === 1 ? unlocked(s.elements, ids)[0] : undefined
      const frame = only?.type === 'frame' ? only : undefined
      const els = frame ? frameContents(frame, unlocked(s.elements)) : unlocked(s.elements, ids)
      if (els.length < 2) return s
      return { ...pushHistory(s), elements: arranged(s.elements, els, mode, frame) }
    }),

  reorder: (id, to) =>
    set((s) => {
      if (s.readOnly) return s
      const i = s.elements.findIndex((e) => e.id === id)
      if (i < 0) return s
      const els = [...s.elements]
      const [el] = els.splice(i, 1)
      const j = { forward: Math.min(i + 1, els.length), backward: Math.max(i - 1, 0), front: els.length, back: 0 }[to]
      if (i === j) return s
      els.splice(j, 0, el)
      return { ...pushHistory(s), elements: els }
    }),

  select: (id, toggle) =>
    set((s) => {
      if (!id) return { selectedIds: [] }
      // a group is picked (or dropped) as a unit
      const ids = expandGroups([id], s.elements)
      if (!toggle) return { selectedIds: ids }
      return { selectedIds: s.selectedIds.includes(id) ? s.selectedIds.filter((x) => !ids.includes(x)) : [...s.selectedIds, ...ids.filter((x) => !s.selectedIds.includes(x))] }
    }),
  selectMany: (ids) => set((s) => ({ selectedIds: expandGroups(ids, s.elements) })),
  setView: (view) => set({ view }),
  notify: (notice) => set({ notice }),

  // typing a name makes one step per burst; the other palette edits are single clicks
  setColorMeta: (hex, patch) => set((s) => s.readOnly ? s : ({ ...pushHistory(s, 'name' in patch ? `name:${hex}` : undefined), colorMeta: { ...s.colorMeta, [hex]: { ...s.colorMeta[hex], ...patch } } })),

  // a color picker scrubbed within COALESCE_MS is one step; changing a different field is another
  setBoard: (patch) => set((s) => s.readOnly ? s : ({ ...pushHistory(s, `board:${Object.keys(patch).sort().join()}`), board: { ...s.board, ...patch } })),
  setExportPrefs: (patch) => set((s) => ({ exportPrefs: { ...s.exportPrefs, ...patch } })),

  restoreHiddenColors: () =>
    set((s) => s.readOnly ? s : ({
      ...pushHistory(s),
      colorMeta: Object.fromEntries(Object.entries(s.colorMeta).map(([hex, m]) => [hex, { ...m, hidden: false }])),
    })),
}))

/** Creates the change handler for one note or frame text editing session. */
export function startTextEdit(id: string) {
  let changed = false
  return (value: string) => {
    const { elements, readOnly, checkpoint, update } = useBoard.getState()
    const el = elements.find((e) => e.id === id)
    if (readOnly || !el || el.locked) return
    const patch = el.type === 'note' && el.text !== value ? { text: value }
      : el.type === 'frame' && el.title !== value ? { title: value }
      : null
    if (!patch) return
    if (!changed) {
      changed = true
      checkpoint()
    }
    update(id, patch)
  }
}
