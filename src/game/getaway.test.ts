import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { route } from '../server/edge'
import { MemoryStore } from '../server/store'
import { PLAYER_CARS } from './data/cars'
import { dayCarIndex, dayStart, fetchBoard, flushPending, loadMe, pendingCount, recentRuns, saveMe, startRun, submitRun, todayUtc } from './daily/getaway'
import { idbAll, idbDelete, idbGet, idbPut, idbReset } from './net/idb'
import { World } from './world/world'

const T0 = Date.UTC(2026, 10, 29, 12, 0, 0)

/** a fetch that talks straight to the real leaderboard handlers on a memory store (no network), which can be switched off */
function fakeNetwork(store = new MemoryStore()) {
  const net = { up: true, calls: 0, store }
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    net.calls++
    if (!net.up) throw new TypeError('offline')
    const which = url.replace('/api/getaway/', '').split('?')[0] as 'start' | 'finish' | 'board'
    return route(new Request('http://x' + url, init), which, { store, secret: 'test' })
  })
  return net
}

beforeEach(() => {
  idbReset()
  const mem = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) })
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(T0)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('Getaway of the Day: the day', () => {
  it('the same date always gives the same car and start, and different dates vary', () => {
    World.init()
    const city = World.build(0, 0, 1)
    const dates = Array.from({ length: 40 }, (_, k) => todayUtc(T0 + k * 86400000))
    const cars = new Set<number>(),
      nodes = new Set<number>()
    for (const d of dates) {
      expect(dayCarIndex(d)).toBe(dayCarIndex(d))
      expect(dayCarIndex(d)).toBeGreaterThanOrEqual(0)
      expect(dayCarIndex(d)).toBeLessThan(PLAYER_CARS.length)
      cars.add(dayCarIndex(d))
      const a = dayStart(city, d),
        b = dayStart(city, d)
      expect(a).toEqual(b)
      // a plain four-way crossing, facing one of its own roads
      expect(city.neighbors(a.node)).toHaveLength(4)
      expect(city.neighbors(a.node)).toContain(a.to)
      expect(city.roundAt(a.node)).toBeUndefined()
      expect(city.isDead(a.node)).toBe(false)
      nodes.add(a.node)
    }
    expect(cars.size).toBeGreaterThan(5)
    expect(nodes.size).toBeGreaterThan(10)
  })
})

describe('Getaway of the Day: IndexedDB wrapper (memory fallback)', () => {
  it('puts, gets, deletes and lists in key order', async () => {
    await idbPut('runs', 'b', { n: 2 })
    await idbPut('runs', 'a', { n: 1 })
    await idbPut('runs', 'c', { n: 3 })
    expect(await idbGet('runs', 'a')).toEqual({ n: 1 })
    expect((await idbAll<{ n: number }>('runs')).map((e) => e.value.n)).toEqual([1, 2, 3])
    await idbDelete('runs', 'b')
    expect(await idbGet('runs', 'b')).toBeUndefined()
    expect(await idbAll('pending')).toEqual([]) // the stores are separate
  })
})

describe('Getaway of the Day: a run through the client and the real server rules', () => {
  const play = async (secs: number, bounty: number, copsDown = 1) => {
    const me = (await loadMe()) ?? (await saveMe('Hesham'))
    const t = await startRun(me)
    expect(t).not.toBeNull()
    vi.setSystemTime(Date.now() + (secs + 2) * 1000)
    return { me, run: { ticket: t!.ticket, date: t!.date, bounty, time: secs, level: 3, copsDown } }
  }

  it('start, play, finish: ranked, remembered locally, and on the board', async () => {
    fakeNetwork()
    const { me, run } = await play(60, 1500)
    const s = await submitRun(me, run)
    expect(s.state).toBe('ranked')
    if (s.state === 'ranked') expect(s.result).toMatchObject({ rank: 1, total: 1, improved: true })
    const { board, live } = await fetchBoard(run.date, me.pid)
    expect(live).toBe(true)
    expect(board!.me).toMatchObject({ rank: 1, bounty: 1500 })
    expect(board!.top[0]).toMatchObject({ name: 'Hesham', pid: me.pid })
    expect(await recentRuns()).toMatchObject([{ bounty: 1500, rank: 1 }])
    expect(await pendingCount()).toBe(0)
  })

  it('offline at the end: the run is kept in IndexedDB, and goes through once, later', async () => {
    const net = fakeNetwork()
    const { me, run } = await play(45, 900)
    net.up = false
    expect((await submitRun(me, run)).state).toBe('queued')
    expect(await pendingCount()).toBe(1)
    expect(await flushPending(me)).toBe(1) // still offline: still waiting
    net.up = true
    expect(await flushPending(me)).toBe(0)
    expect(await pendingCount()).toBe(0)
    const { board } = await fetchBoard(run.date, me.pid)
    expect(board!.me).toMatchObject({ rank: 1, bounty: 900 })
    // sending it again does nothing new: the ticket was used
    expect((await submitRun(me, run)).state).toBe('rejected')
    expect(await pendingCount()).toBe(0)
  })

  it('the server refusing a run for good drops it instead of retrying forever', async () => {
    fakeNetwork()
    const { me, run } = await play(30, 700)
    const cheat = await submitRun(me, { ...run, bounty: 900000 })
    expect(cheat).toMatchObject({ state: 'rejected' })
    expect(await pendingCount()).toBe(0)
  })

  it('a server error keeps the run for later; no leaderboard at all means an unranked run and the last board seen', async () => {
    const net = fakeNetwork()
    const { me, run } = await play(40, 600)
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 503 }))
    expect((await submitRun(me, run)).state).toBe('queued')
    expect(await startRun(me)).toBeNull()
    // the board falls back to the one remembered from the last time it was reachable
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => route(new Request('http://x' + url, init), 'board', { store: net.store, secret: 'test' }))
    await fetchBoard(run.date, me.pid)
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('offline')
    })
    const cached = await fetchBoard(run.date, me.pid)
    expect(cached.live).toBe(false)
    expect(cached.board?.date).toBe(run.date)
  })
})
