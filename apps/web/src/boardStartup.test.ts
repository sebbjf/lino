import { afterEach, expect, it, vi } from 'vitest'
import { activateUpdate, setBookmarkletHref, sharedBoardFailure, watchForUpdate } from './boardStartup.ts'
import { ConnectionNeeded } from './data/apiConnection.ts'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('assigns the generated bookmarklet directly as the anchor href', () => {
  const setAttribute = vi.fn()
  setBookmarkletHref({ setAttribute } as unknown as HTMLAnchorElement, 'https://lino.test')
  expect(setAttribute).toHaveBeenCalledWith(
    'href',
    "javascript:void(window.open('https://lino.test/board/?add='+encodeURIComponent(location.href),'_blank'))",
  )
})

it('preserves the offline error and offers retry only for a recoverable failure', () => {
  const offline = 'Opening a shared board needs a connection.'
  const missing = 'This board does not exist or has expired.'
  expect(sharedBoardFailure(new ConnectionNeeded(offline))).toEqual({ message: offline, retry: true })
  expect(sharedBoardFailure(new Error(missing))).toEqual({ message: missing, retry: false })
})

it('ignores a first install and observes a later waiting worker without activating it', async () => {
  vi.stubGlobal('document', new EventTarget())
  const worker = Object.assign(new EventTarget(), { postMessage: vi.fn() })
  const registration = Object.assign(new EventTarget(), {
    installing: worker as EventTarget | null,
    waiting: null as EventTarget | null,
  })
  const serviceWorkers = Object.assign(new EventTarget(), {
    controller: null as EventTarget | null,
    register: async () => registration,
  })
  const show = vi.fn()
  const stop = watchForUpdate(serviceWorkers as unknown as ServiceWorkerContainer, show)
  try {
    await Promise.resolve()
    registration.installing = null
    registration.waiting = worker
    worker.dispatchEvent(new Event('statechange'))
    expect(show).toHaveBeenLastCalledWith(null)
    serviceWorkers.controller = new EventTarget()
    serviceWorkers.dispatchEvent(new Event('controllerchange'))
    expect(show).toHaveBeenLastCalledWith(worker)
    expect(worker.postMessage).not.toHaveBeenCalled()
  } finally {
    stop()
  }
})

it('requests activation and waits until the worker has finished activating', async () => {
  const worker = Object.assign(new EventTarget(), { state: 'installed', postMessage: vi.fn() })
  const done = vi.fn()
  const activation = activateUpdate(worker as unknown as ServiceWorker).then(done)
  expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'SKIP_WAITING' })
  worker.state = 'activating'
  worker.dispatchEvent(new Event('statechange'))
  await Promise.resolve()
  expect(done).not.toHaveBeenCalled()
  worker.state = 'activated'
  worker.dispatchEvent(new Event('statechange'))
  await activation
  expect(done).toHaveBeenCalledTimes(1)
})
