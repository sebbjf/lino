import { bookmarklet } from './board/link.ts'

export function setBookmarkletHref(anchor: HTMLAnchorElement | null, origin: string) {
  // React sanitizes javascript: URL props. This URL comes only from our generator.
  anchor?.setAttribute('href', bookmarklet(origin))
}

const missingBoard = 'This board does not exist or has expired.'

export function sharedBoardFailure(error: unknown) {
  const message = error instanceof Error ? error.message : 'Sharing is not available right now.'
  // loadShared preserves the API's error message but does not expose the HTTP status.
  return { message, retry: message !== missingBoard }
}

export function watchForUpdate(serviceWorkers: ServiceWorkerContainer, show: (worker: ServiceWorker | null) => void) {
  const listeners = new AbortController()
  const options = { signal: listeners.signal }
  const watched = new WeakSet<ServiceWorker>()
  let timer: ReturnType<typeof setInterval> | undefined

  void serviceWorkers.register('/sw.js', { scope: '/board/' }).then((registration) => {
    if (listeners.signal.aborted) return
    const inspect = () => {
      for (const worker of [registration.installing, registration.waiting]) {
        if (!worker || watched.has(worker)) continue
        watched.add(worker)
        worker.addEventListener('statechange', inspect, options)
      }
      show(serviceWorkers.controller ? registration.waiting : null)
    }
    const check = () => void registration.update().catch(() => {}) // an offline tab can check again later
    registration.addEventListener('updatefound', inspect, options)
    serviceWorkers.addEventListener('controllerchange', inspect, options)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') check()
    }, options)
    timer = setInterval(check, 60 * 60_000)
    inspect()
  }).catch(console.error)

  return () => {
    listeners.abort()
    clearInterval(timer)
  }
}

export function activateUpdate(worker: ServiceWorker) {
  return new Promise<void>((resolve, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(timer)
      worker.removeEventListener('statechange', inspect)
      if (error) reject(error)
      else resolve()
    }
    const inspect = () => {
      if (worker.state === 'activated') finish()
      if (worker.state === 'redundant') finish(new Error('The update was replaced.'))
    }
    const timer = setTimeout(() => finish(new Error('The update did not activate.')), 15_000)
    worker.addEventListener('statechange', inspect)
    if (worker.state === 'installed') worker.postMessage({ type: 'SKIP_WAITING' })
    inspect()
  })
}
