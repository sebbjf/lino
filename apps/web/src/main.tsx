import { Component, StrictMode, useEffect, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { exportBoardFile } from './data/boardFile.ts'
import { openBoardFromDisk } from './data/boardDisk.ts'
import { Button, buttonVariants } from './components/ui/button.tsx'
import { addLink, isImageUrl, sharedUrl } from './board/link.ts'
import { loadShared, sharedId } from './data/share.ts'
import { flushSaves, loadBoard, startAutosave, sweepStoredImages } from './data/storage.ts'
import { startTheme } from './board/settings.ts'
import { useBoard } from './board/store.ts'
import { activateUpdate, sharedBoardFailure, watchForUpdate } from './boardStartup.ts'
import './index.css'

startTheme()
const shared = sharedId()
let sharedFailure: ReturnType<typeof sharedBoardFailure> | undefined
if (shared) {
  // A shared board never touches the local one.
  await loadShared(shared).catch((error: unknown) => { sharedFailure = sharedBoardFailure(error) })
} else {
  // load before rendering and autosaving, so an empty first render never overwrites the saved board
  // no autosave after a failed load: it would write this empty board over the saved ones
  await loadBoard().then(
    async () => {
      startAutosave()
      // before anything renders, so no image added meanwhile can be swept, and with nothing to undo yet
      await sweepStoredImages().catch(() => {})
      window.launchQueue?.setConsumer(({ files }) => {
        for (const file of files) void openBoardFromDisk(file)
      })
    },
    () => useBoard.getState().notify('Saved boards could not be loaded, so changes will not be kept. Reload to try again.'))
}

// "Send to Lino" bookmarklet: add the page it sent, then drop the param so a reload does not add it again
const sent = shared ? null : sharedUrl(location.search)
if (sent) {
  history.replaceState(null, '', location.pathname)
  // ponytail: the link reader cannot fetch a bare image, so an image URL is a link card too; add an API image proxy to do better
  if (isImageUrl(sent)) useBoard.getState().notify('Added as a link: Lino cannot read images from other sites.')
  addLink(sent)
}

function SharedBoard({ id }: { id: string }) {
  const [failure, setFailure] = useState(sharedFailure)
  const [loading, setLoading] = useState(false)

  async function retry() {
    setLoading(true)
    try {
      await loadShared(id)
      setFailure(undefined)
    } catch (error) {
      setFailure(sharedBoardFailure(error))
    } finally {
      setLoading(false)
    }
  }

  if (!failure) return <App />
  return (
    <main className="grid min-h-dvh place-items-center px-4 text-center">
      <div>
        <h1 className="text-4xl font-semibold tracking-[-0.04em]">
          This board could not be opened
        </h1>
        <p role="status" className="mt-2 text-sm text-muted-foreground">{failure.message}</p>
        <div className="mt-6 flex justify-center gap-2">
          {failure.retry && <Button disabled={loading} onClick={() => void retry()}>{loading ? 'Retrying…' : 'Retry'}</Button>}
          <a href="/board/" className={buttonVariants({ variant: 'outline' })}>Open your board</a>
        </div>
      </div>
    </main>
  )
}

function UpdatePrompt() {
  const [worker, setWorker] = useState<ServiceWorker | null>(null)
  const [dismissed, setDismissed] = useState<ServiceWorker | null>(null)
  const [reloading, setReloading] = useState(false)
  const [failure, setFailure] = useState<{ worker: ServiceWorker; message: string }>()

  useEffect(() => {
    if (import.meta.env.PROD && 'serviceWorker' in navigator) {
      return watchForUpdate(navigator.serviceWorker, setWorker)
    }
  }, [])

  const update = worker ?? failure?.worker ?? null
  if ((!update || update === dismissed) && !reloading) return null

  async function reload() {
    if (!update || reloading) return
    setReloading(true)
    try {
      // flushed again after activating, which can take a while: the board stays editable meanwhile
      if (await flushSaves()) {
        await activateUpdate(update)
        if (await flushSaves()) return location.reload()
      }
      setFailure({ worker: update, message: 'Your last changes could not be saved, so the page was not reloaded.' })
    } catch (error) {
      console.error(error)
      setFailure({ worker: update, message: 'Could not reload for the update.' })
    }
    setReloading(false)
  }

  return (
    <aside className="fixed inset-x-4 bottom-44 z-[60] mx-auto flex w-fit max-w-[calc(100%-2rem)] flex-wrap items-center gap-2 rounded-2xl border bg-card p-2 pl-4 text-sm shadow-soft">
      <p role="status">{failure?.worker === update && !reloading ? failure?.message : 'A new version is ready'}</p>
      <Button size="sm" disabled={reloading} onClick={() => void reload()}>{reloading ? 'Reloading…' : 'Reload'}</Button>
      <Button size="sm" variant="ghost" disabled={reloading} onClick={() => setDismissed(update)}>Dismiss</Button>
    </aside>
  )
}

/** A render error shows a way out instead of a blank page. */
class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError = () => ({ failed: true })
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <main className="grid min-h-dvh place-items-center px-4 text-center">
        <div>
          <h1 className="text-4xl font-semibold tracking-[-0.04em]">This board stopped working</h1>
          <p className="mt-2 text-sm text-muted-foreground">Export a copy to be safe, then reload the page.</p>
          <div className="mt-6 flex justify-center gap-2">
            <Button onClick={() => exportBoardFile().catch(() => alert('Could not export the board.'))}>Export board</Button>
            <Button variant="outline" onClick={() => location.reload()}>
              Reload
            </Button>
          </div>
        </div>
      </main>
    )
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      {shared ? <SharedBoard id={shared} /> : <App />}
      <UpdatePrompt />
    </ErrorBoundary>
  </StrictMode>,
)
