import { useBoard } from '../board/store.ts'

/** Copies `text` and says so in the notice (also when the browser refuses). Works on read-only boards. */
export async function copyText(text: string, what = text) {
  try {
    await navigator.clipboard.writeText(text)
    useBoard.getState().notify(`${what} copied.`)
  } catch {
    useBoard.getState().notify('Could not copy to the clipboard.')
  }
}
