import { create } from 'zustand'
import { useBoard } from '../board/store.ts'
import { boardFileBody, boardFileName, exportBoardFile, importBoardFile, readBoardFile } from './boardFile.ts'
import { pickDiskFile, pickDiskTarget, requestWrite, writeDiskFile } from './diskFile.ts'
import { canUseFiles, contentChanged, saveDecision, type DiskHandle, type FileLink } from './fileLink.ts'
import { captureSnapshot, openSnapshot } from './snapshot.ts'
import { setFileLink, switchBoard } from './storage.ts'

export const supportsDiskFiles = typeof window !== 'undefined' && canUseFiles(window)

type OverwriteChoice = 'overwrite' | 'save-as' | 'cancel'
type OverwritePrompt = { name: string; choose: (choice: OverwriteChoice) => void }
export const useOverwritePrompt = create<{ prompt: OverwritePrompt | null }>(() => ({ prompt: null }))

function askOverwrite(name: string) {
  return new Promise<OverwriteChoice>((resolve) => {
    useOverwritePrompt.setState({ prompt: { name, choose: resolve } })
  }).finally(() => useOverwritePrompt.setState({ prompt: null }))
}

let pendingFileAction: Promise<void> | undefined
async function runFileAction(action: () => Promise<void>, failure: string, wait = false) {
  const previous = pendingFileAction
  if (previous && !wait) return

  // Reserve a place before waiting so file launches run in arrival order.
  let finish!: () => void
  const pending = new Promise<void>((resolve) => { finish = resolve })
  pendingFileAction = pending
  if (previous) await previous

  try {
    await action()
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return
    const denied = e instanceof DOMException && e.name === 'NotAllowedError'
    useBoard.getState().notify(denied ? 'Lino needs permission to save to that file.' : failure)
  } finally {
    if (pendingFileAction === pending) pendingFileAction = undefined
    finish()
  }
}

/** Opens a file whose board is already here. A file edited elsewhere is loaded as one undo step, but never over unsaved changes. */
async function openLinked(id: string, handle: DiskHandle) {
  await switchBoard(id)
  const { boardId, fileLinks, notify } = useBoard.getState()
  const link = fileLinks[id]
  if (boardId !== id || !link) return // the switch failed and said so
  const file = await handle.getFile()
  if (file.lastModified === link.lastModified) return
  const keepMine = () => notify('This file changed on disk, but the board has unsaved changes. Save to choose which version to keep.')
  if (link.dirty) return keepMine()
  const { skipped: _, ...snap } = await readBoardFile(file)
  // edited, or switched away from, while the file was being read
  const untouched = () => useBoard.getState().boardId === id && !useBoard.getState().fileLinks[id]?.dirty
  if (!untouched()) return keepMine()
  await openSnapshot(snap, 'replace')
  await setFileLink(id, { handle, lastModified: file.lastModified, dirty: false })
  notify('Loaded the newer version from disk. Undo brings back the previous one.')
}

export function openBoardFromDisk(launched?: DiskHandle) {
  return runFileAction(async () => {
    const handle = launched ?? await pickDiskFile()
    const { boards, fileLinks } = useBoard.getState()
    for (const { id } of boards) {
      const link = fileLinks[id]
      if (link && await handle.isSameEntry(link.handle)) {
        return openLinked(id, handle)
      }
    }
    const file = await handle.getFile()
    const id = await importBoardFile(file)
    if (id) await setFileLink(id, { handle, lastModified: file.lastModified, dirty: false })
  }, 'Could not open the board file.', launched !== undefined)
}

async function confirmTarget(link: FileLink) {
  const { handle } = link
  const file = await handle.getFile().catch((e: unknown) => {
    if (e instanceof DOMException && e.name === 'NotFoundError') return undefined
    throw e
  })
  if (!file) {
    useBoard.getState().notify('The linked file is gone; choose where to save.')
    return pickDiskTarget(boardFileName())
  }
  const decision = saveDecision(link, file.lastModified)
  if (decision === 'write') return handle
  const choice = await askOverwrite(handle.name)
  if (choice === 'overwrite') return handle
  if (choice === 'save-as') return pickDiskTarget(boardFileName())
}

async function prepareTarget(link: FileLink | undefined) {
  // Pick or ask for write access while the initiating gesture is still active.
  if (!link) return pickDiskTarget(boardFileName())
  if (!await requestWrite(link.handle)) throw new DOMException('Write permission denied', 'NotAllowedError')
  return link.handle
}

async function saveBoardToDisk(saveAs: boolean) {
  const { boardId, fileLinks } = useBoard.getState()
  const link = saveAs ? undefined : fileLinks[boardId]
  const snapshot = captureSnapshot()
  let dirty = false
  // Edits after the save started still need to be written to disk.
  const unsubscribe = useBoard.subscribe((s, prev) => {
    if (s.boardId === boardId && contentChanged(s, prev)) dirty = true
  })
  try {
    const target = await prepareTarget(link)
    const body = await boardFileBody(snapshot)
    const handle = link ? await confirmTarget(link) : target
    if (!handle || !useBoard.getState().boards.some((b) => b.id === boardId)) return
    const lastModified = await writeDiskFile(handle, body)
    await setFileLink(boardId, { handle, lastModified, dirty })
  } finally {
    unsubscribe()
  }
}

export function saveBoardFile(saveAs = false) {
  const { elements, readOnly } = useBoard.getState()
  if (!elements.length) return
  const save = supportsDiskFiles && !readOnly
    ? () => saveBoardToDisk(saveAs)
    : exportBoardFile
  return runFileAction(save, 'Could not save the board file.')
}
