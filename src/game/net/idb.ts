// A tiny promise wrapper over IndexedDB for the things localStorage is bad at: queued results waiting to be sent, the last leaderboard seen, a history of
// runs. Everything falls back to plain memory when IndexedDB is missing or blocked (private mode, tests), so callers never have to care.

export type StoreName = 'pending' | 'boards' | 'runs'
const NAMES: StoreName[] = ['pending', 'boards', 'runs']

const memory: Record<StoreName, Map<string, unknown>> = { pending: new Map(), boards: new Map(), runs: new Map() }
let dbp: Promise<IDBDatabase | null> | null = null

function open(): Promise<IDBDatabase | null> {
  dbp ??= new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null)
      const req = indexedDB.open('heatline', 1)
      req.onupgradeneeded = () => {
        for (const n of NAMES) req.result.createObjectStore(n)
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
      req.onblocked = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
  return dbp
}

/** run one request on a store; any failure means "use memory" */
async function withStore<T>(name: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<{ ok: true; value: T } | { ok: false }> {
  const db = await open()
  if (!db) return { ok: false }
  return new Promise((resolve) => {
    try {
      const req = fn(db.transaction(name, mode).objectStore(name))
      req.onsuccess = () => resolve({ ok: true, value: req.result })
      req.onerror = () => resolve({ ok: false })
    } catch {
      resolve({ ok: false })
    }
  })
}

export async function idbPut(name: StoreName, key: string, value: unknown): Promise<void> {
  memory[name].set(key, value)
  await withStore(name, 'readwrite', (s) => s.put(value, key))
}

export async function idbGet<T>(name: StoreName, key: string): Promise<T | undefined> {
  const r = await withStore(name, 'readonly', (s) => s.get(key))
  return r.ok ? (r.value as T | undefined) : (memory[name].get(key) as T | undefined)
}

export async function idbDelete(name: StoreName, key: string): Promise<void> {
  memory[name].delete(key)
  await withStore(name, 'readwrite', (s) => s.delete(key))
}

/** every entry, oldest key first */
export async function idbAll<T>(name: StoreName): Promise<{ key: string; value: T }[]> {
  const keys = await withStore(name, 'readonly', (s) => s.getAllKeys())
  if (keys.ok) {
    const vals = await withStore(name, 'readonly', (s) => s.getAll())
    if (vals.ok) return (keys.value as string[]).map((key, i) => ({ key, value: (vals.value as T[])[i] })).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  }
  return [...memory[name]].map(([key, value]) => ({ key, value: value as T })).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

/** forget everything held in memory and reopen next time (tests) */
export function idbReset(): void {
  for (const n of NAMES) memory[n].clear()
  dbp = null
}
