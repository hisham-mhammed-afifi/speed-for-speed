import type { Store } from './store'

// "Getaway of the Day": the rules of the daily leaderboard. Pure functions over a Store, so they run the same on the edge, in the dev server and in tests.
//
// How a score is trusted (it stops casual cheating, not a determined scripter):
//  1. /start gives a ticket signed with a server secret (who, which day, when it started, a one-use number).
//  2. /finish must present that ticket with the player's own secret, the same day, once, after enough real time has passed for the run,
//     and with a bounty the game's rules could actually have paid in that time.

export interface Env {
  /** signs the tickets */
  secret: string
}

export interface Result {
  status: number
  body: Record<string, unknown>
}

const DAY = 86400
/** most the game can pay per second of pursuit, with generous room for combos, smashed props and civilian crashes */
export const MAX_BOUNTY_PER_SEC = 450
export const COP_BOUNTY = 500
export const MAX_START_PER_PLAYER = 120
export const MAX_START_PER_IP = 600

const enc = new TextEncoder()

function b64u(bytes: ArrayBuffer | Uint8Array): string {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let s = ''
  for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i])
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const hex = (bytes: ArrayBuffer): string => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')

/** the public id of a player: a hash of their private secret */
export async function pidOf(secret: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode('pid:' + secret))).slice(0, 16)
}

async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return b64u(await crypto.subtle.sign('HMAC', key, enc.encode(data)))
}

interface Ticket {
  pid: string
  date: string
  t0: number
  n: string
}

async function makeTicket(env: Env, t: Ticket): Promise<string> {
  const body = b64u(enc.encode(JSON.stringify(t)))
  return body + '.' + (await hmac(env.secret, body))
}

async function readTicket(env: Env, ticket: unknown): Promise<Ticket | null> {
  if (typeof ticket !== 'string' || ticket.length > 500) return null
  const [body, sig] = ticket.split('.')
  if (!body || !sig || (await hmac(env.secret, body)) !== sig) return null
  try {
    const json = atob(body.replace(/-/g, '+').replace(/_/g, '/'))
    const t = JSON.parse(json) as Ticket
    return typeof t.pid === 'string' && typeof t.date === 'string' && typeof t.t0 === 'number' && typeof t.n === 'string' ? t : null
  } catch {
    return null
  }
}

/** the day, in UTC, so the whole world shares one */
export const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

/** ISO week id (YYYY-Www) of a YYYY-MM-DD date */
export function isoWeek(date: string): string {
  const [y, m, d] = date.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d))
  const dow = t.getUTCDay() || 7
  t.setUTCDate(t.getUTCDate() + 4 - dow) // the Thursday of this week decides the year
  const yearStart = Date.UTC(t.getUTCFullYear(), 0, 1)
  const week = Math.ceil(((t.getTime() - yearStart) / 86400000 + 1) / 7)
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

const BLOCKED = ['admin', 'fuck', 'shit', 'nazi', 'rape', 'cunt', 'bitch']

/** 3-16 letters, digits and single spaces; null when it is not acceptable */
export function cleanName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const name = raw.trim().replace(/\s+/g, ' ')
  if (!/^[A-Za-z0-9 ]{3,16}$/.test(name)) return null
  const flat = name.toLowerCase().replace(/ /g, '')
  return BLOCKED.some((w) => flat.includes(w)) ? null : name
}

/** score = bounty first, then the faster pursuit wins a tie */
export const encodeScore = (bounty: number, time: number): number => bounty * 1e4 - Math.min(9999, Math.floor(time))
export const decodeScore = (score: number): { bounty: number; time: number } => {
  const bounty = Math.ceil(score / 1e4)
  return { bounty, time: bounty * 1e4 - score }
}

/** the most a run of this length could have earned (the same rates the game pays, with room to spare) */
export const maxBounty = (time: number, copsDown: number): number => Math.floor(time * MAX_BOUNTY_PER_SEC + copsDown * COP_BOUNTY + 500)

const validDate = (d: unknown): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d))

const bad = (status: number, error: string): Result => ({ status, body: { error } })

export async function handleStart(store: Store, env: Env, body: { secret?: unknown; name?: unknown }, ip: string, now: number): Promise<Result> {
  const secret = body.secret
  if (typeof secret !== 'string' || secret.length < 16 || secret.length > 128) return bad(400, 'bad secret')
  const name = cleanName(body.name)
  if (!name) return bad(400, 'bad name')
  const date = dayOf(now)
  const pid = await pidOf(secret)
  if ((await store.incr(`rl:p:${pid}:${date}`, 2 * DAY)) > MAX_START_PER_PLAYER) return bad(429, 'too many runs today')
  if ((await store.incr(`rl:i:${ip}:${date}`, 2 * DAY)) > MAX_START_PER_IP) return bad(429, 'too many runs from here today')
  await store.set(`name:${pid}`, name, 60 * DAY)
  const n = b64u(crypto.getRandomValues(new Uint8Array(12)))
  return { status: 200, body: { ticket: await makeTicket(env, { pid, date, t0: now, n }), date, pid } }
}

interface FinishBody {
  secret?: unknown
  ticket?: unknown
  bounty?: unknown
  time?: unknown
  level?: unknown
  copsDown?: unknown
}

export async function handleFinish(store: Store, env: Env, body: FinishBody, now: number): Promise<Result> {
  const t = await readTicket(env, body.ticket)
  if (!t) return bad(403, 'bad ticket')
  if (typeof body.secret !== 'string' || (await pidOf(body.secret)) !== t.pid) return bad(403, 'not your ticket')
  // a run started just before midnight may still be sent the next day
  if (t.date !== dayOf(now) && t.date !== dayOf(now - DAY * 1000)) return bad(410, 'that day is over')
  if (now < t.t0 || now - t.t0 > 6 * 3600 * 1000) return bad(400, 'bad timing')
  const num = (v: unknown, lo: number, hi: number): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null)
  const bounty = num(body.bounty, 0, 5e6),
    time = num(body.time, 5, 3600),
    level = num(body.level, 1, 5),
    copsDown = num(body.copsDown, 0, 300)
  if (bounty === null || time === null || level === null || copsDown === null) return bad(400, 'bad numbers')
  if (bounty > maxBounty(time, copsDown)) return bad(422, 'that bounty is not possible')
  if ((now - t.t0) / 1000 < time * 0.9 - 3) return bad(422, 'that was too fast')
  if (!(await store.setNx(`used:${t.n}`, '1', 3 * DAY))) return bad(409, 'ticket already used')

  const day = `lb:${t.date}`,
    week = `lbw:${isoWeek(t.date)}`
  const score = encodeScore(Math.floor(bounty), time)
  const before = await store.zscore(day, t.pid)
  await store.zaddGt(day, score, t.pid, 8 * DAY)
  await store.zaddGt(week, score, t.pid, 40 * DAY)
  const best = (await store.zscore(day, t.pid)) ?? score
  const pos = (await store.zrevrank(day, t.pid)) ?? 0
  const total = await store.zcard(day)
  let ahead: { name: string; bounty: number; time: number } | null = null
  if (pos > 0) {
    const [row] = await store.zrevrange(day, pos - 1, pos - 1)
    if (row) ahead = { name: (await store.get(`name:${row.member}`)) ?? 'Someone', ...decodeScore(row.score) }
  }
  return { status: 200, body: { rank: pos + 1, total, best: decodeScore(best), improved: before === null || score > before, ahead, date: t.date } }
}

interface Row {
  rank: number
  pid: string
  name: string
  bounty: number
  time: number
}

async function rows(store: Store, key: string, n: number): Promise<Row[]> {
  const top = await store.zrevrange(key, 0, n - 1)
  const names = await Promise.all(top.map((r) => store.get(`name:${r.member}`)))
  return top.map((r, i) => ({ rank: i + 1, pid: r.member, name: names[i] ?? 'Someone', ...decodeScore(r.score) }))
}

export async function handleBoard(store: Store, query: { date?: string | null; pid?: string | null }, now: number): Promise<Result> {
  const date = query.date && validDate(query.date) ? query.date : dayOf(now)
  const week = isoWeek(date)
  const [top, weekTop, total] = await Promise.all([rows(store, `lb:${date}`, 20), rows(store, `lbw:${week}`, 5), store.zcard(`lb:${date}`)])
  let me: { rank: number; bounty: number; time: number } | null = null
  const pid = query.pid && /^[0-9a-f]{16}$/.test(query.pid) ? query.pid : null
  if (pid) {
    const pos = await store.zrevrank(`lb:${date}`, pid)
    const score = await store.zscore(`lb:${date}`, pid)
    if (pos !== null && score !== null) me = { rank: pos + 1, ...decodeScore(score) }
  }
  return { status: 200, body: { date, week, total, top, weekTop, me, serverNow: now } }
}
