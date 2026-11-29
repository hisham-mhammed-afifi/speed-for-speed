/** Loaded pictures, keyed by file name (e.g. "cars/xyz.webp"). */
export const images: Record<string, HTMLImageElement> = {}

/** Every file is requested once: later requests for it share the first one's promise. */
const requests = new Map<string, Promise<void>>()

function fetchOne(f: string, low: boolean): Promise<void> {
  const known = requests.get(f)
  if (known) return known
  const p = new Promise<void>((resolve) => {
    const im = new Image()
    // pictures needed later are fetched at low priority so they never compete with what the screen needs right now
    if (low) (im as HTMLImageElement & { fetchPriority?: string }).fetchPriority = 'low'
    im.decoding = 'async'
    im.onload = () => {
      // decode before it counts as loaded, so the first frame that draws it does not stall on decoding
      const done = () => {
        images[f] = im
        resolve()
      }
      if (typeof im.decode === 'function') im.decode().then(done, done)
      else done()
    }
    im.onerror = () => {
      console.warn('missing image', f)
      resolve()
    }
    im.src = import.meta.env.BASE_URL + f
  })
  requests.set(f, p)
  return p
}

/**
 * Load pictures. `low` marks them as not needed yet (fetched at low priority, in the background); `onProgress` gets 0..1.
 * Already requested files are not requested again, so it is safe to call this for the same file from several places.
 */
export function loadImages(files: string[], onProgress?: (p: number) => void, low = false): Promise<void> {
  let done = 0
  const total = files.length
  if (!total) {
    onProgress?.(1)
    return Promise.resolve()
  }
  return Promise.all(
    files.map((f) =>
      fetchOne(f, low).then(() => {
        onProgress?.(++done / total)
      }),
    ),
  ).then(() => undefined)
}

/** Resolves once all these pictures are ready (immediately for those that already are). */
export const ensureLoaded = (files: string[]): Promise<void> => loadImages(files)

export const isLoaded = (f: string): boolean => f in images

/** forget everything (tests) */
export function resetAssets(): void {
  requests.clear()
  for (const k of Object.keys(images)) delete images[k]
}
