import { pidOf } from '../../server/getaway'
import { PLAYER_CARS } from '../data/cars'
import { idbAll, idbDelete, idbGet, idbPut } from '../net/idb'
import { TILE } from '../world/city'
import type { City } from '../world/city'

// "Getaway of the Day": the client side. What a day is made of (the car and the start, the same for everyone), who you are (a private secret and a
// nickname, no login), talking to the leaderboard API, and keeping finished runs safe in IndexedDB until they have been sent.

export interface BoardRow {
  rank: number
  pid: string
  name: string
  bounty: number
  time: number
}
export interface Board {
  date: string
  week: string
  total: number
  top: BoardRow[]
  weekTop: BoardRow[]
  me: { rank: number; bounty: number; time: number } | null
  serverNow: number
}
export interface FinishOk {
  rank: number
  total: number
  best: { bounty: number; time: number }
  improved: boolean
  ahead: { name: string; bounty: number; time: number } | null
  date: string
}
export interface RunReport {
  ticket: string
  date: string
  bounty: number
  time: number
  level: number
  copsDown: number
}
export interface Me {
  secret: string
  name: string
  pid: string
}

// ---------------------------------------------------------------- the day

/** the day, in UTC, shared by the whole world */
export const todayUtc = (now = Date.now()): string => new Date(now).toISOString().slice(0, 10)

function hashStr(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  h ^= h >>> 15
  h = Math.imul(h, 2246822519)
  h ^= h >>> 13
  return h >>> 0
}

/** which car the day is driven in: any of the 12, no upgrades */
export const dayCarIndex = (date: string): number => hashStr('car:' + date) % PLAYER_CARS.length

/**
 * The day's start: a plain four-way crossing in the home town (not a roundabout, a square or a bend) and which of its four roads to face.
 * `city` is the window around the home tile, as at the start of every run.
 */
export function dayStart(city: City, date: string): { node: number; to: number } {
  const cands: number[] = []
  for (let j = 3; j <= TILE - 3; j++)
    for (let i = 3; i <= TILE - 3; i++) {
      const n = city.nodeId(TILE + i, TILE + j)
      if (city.isDead(n) || city.roundAt(n)) continue
      const nb = city.neighbors(n)
      if (nb.length === 4 && nb.every((m) => !city.isDead(m) && !city.roundAt(m))) cands.push(n)
    }
  const node = cands[hashStr('start:' + date) % cands.length]
  const nb = city.neighbors(node)
  return { node, to: nb[hashStr('dir:' + date) % nb.length] }
}

// ---------------------------------------------------------------- who you are

const ME_KEY = 'heatline.getaway'

function randomSecret(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** your nickname and private secret, made the first time (the secret never leaves this device except to prove a score is yours) */
export async function loadMe(): Promise<Me | null> {
  try {
    const raw = localStorage.getItem(ME_KEY)
    if (!raw) return null
    const m = JSON.parse(raw) as { secret?: string; name?: string }
    if (typeof m.secret !== 'string' || typeof m.name !== 'string') return null
    return { secret: m.secret, name: m.name, pid: await pidOf(m.secret) }
  } catch {
    return null
  }
}

export async function saveMe(name: string): Promise<Me> {
  let secret: string | null = null
  try {
    secret = (JSON.parse(localStorage.getItem(ME_KEY) ?? 'null') as { secret?: string } | null)?.secret ?? null
  } catch {
    /* start fresh */
  }
  secret ??= randomSecret()
  try {
    localStorage.setItem(ME_KEY, JSON.stringify({ secret, name }))
  } catch {
    /* private mode: it lasts as long as the page */
  }
  return { secret, name, pid: await pidOf(secret) }
}

// ---------------------------------------------------------------- the API

interface Reply<T> {
  status: number
  body: T
}

async function call<T>(path: string, init?: RequestInit): Promise<Reply<T> | null> {
  try {
    const r = await fetch('/api/getaway/' + path, init)
    return { status: r.status, body: (await r.json().catch(() => ({}))) as T }
  } catch {
    return null // offline
  }
}

const post = (path: string, body: unknown) => call<Record<string, unknown>>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

/** a ticket for a ranked run, or null when the leaderboard cannot be reached (the run is then played unranked) */
export async function startRun(me: Me): Promise<{ ticket: string; date: string } | null> {
  const r = await post('start', { secret: me.secret, name: me.name })
  return r && r.status === 200 && typeof r.body.ticket === 'string' ? { ticket: r.body.ticket, date: String(r.body.date) } : null
}

export type Submit = { state: 'ranked'; result: FinishOk } | { state: 'queued' } | { state: 'rejected'; error: string }

const pendingKey = (r: RunReport) => r.date + ':' + r.ticket.slice(-24)

/**
 * Send a finished run. If the network or the server is down it is kept in IndexedDB and sent later (flushPending); if the server refuses it for
 * good (a bad number, a used ticket, an old day) it is dropped.
 */
export async function submitRun(me: Me, run: RunReport): Promise<Submit> {
  const r = await post('finish', { secret: me.secret, ...run })
  if (!r || r.status >= 500) {
    await idbPut('pending', pendingKey(run), run)
    return { state: 'queued' }
  }
  await idbDelete('pending', pendingKey(run))
  if (r.status !== 200) return { state: 'rejected', error: String(r.body.error ?? 'refused') }
  const result = r.body as unknown as FinishOk
  await idbPut('runs', String(Date.now()), { date: run.date, bounty: run.bounty, time: run.time, rank: result.rank })
  trimRuns()
  return { state: 'ranked', result }
}

/** try again with every run that is waiting; returns how many are still waiting */
export async function flushPending(me: Me): Promise<number> {
  const waiting = await idbAll<RunReport>('pending')
  for (const { value } of waiting) await submitRun(me, value)
  return (await idbAll('pending')).length
}

export const pendingCount = async (): Promise<number> => (await idbAll('pending')).length

async function trimRuns(): Promise<void> {
  const all = await idbAll('runs')
  for (const { key } of all.slice(0, Math.max(0, all.length - 60))) await idbDelete('runs', key)
}

/** your own recent runs, newest first */
export async function recentRuns(n = 10): Promise<{ date: string; bounty: number; time: number; rank: number }[]> {
  return (await idbAll<{ date: string; bounty: number; time: number; rank: number }>('runs')).map((e) => e.value).reverse().slice(0, n)
}

/** today's board: the live one when reachable (and remembered), otherwise the last one seen */
export async function fetchBoard(date: string, pid: string | null): Promise<{ board: Board | null; live: boolean }> {
  const r = await call<Board>(`board?date=${date}${pid ? '&pid=' + pid : ''}`)
  if (r && r.status === 200) {
    await idbPut('boards', date, r.body)
    return { board: r.body, live: true }
  }
  return { board: (await idbGet<Board>('boards', date)) ?? null, live: false }
}
