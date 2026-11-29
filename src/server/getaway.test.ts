import { beforeEach, describe, expect, it } from 'vitest'
import { route } from './edge'
import { cleanName, decodeScore, encodeScore, handleBoard, handleFinish, handleStart, isoWeek, maxBounty, MAX_START_PER_PLAYER, pidOf } from './getaway'
import { MemoryStore } from './store'

const env = { secret: 'test-signing-secret' }
const A = 'a'.repeat(32),
  B = 'b'.repeat(32)
const T0 = Date.UTC(2026, 10, 29, 12, 0, 0) // 2026-11-29, noon UTC
let store: MemoryStore
beforeEach(() => {
  store = new MemoryStore()
})

/** start a run, play it for `secs` of real time, and finish it */
async function run(secret: string, name: string, o: { bounty: number; time: number; copsDown?: number; level?: number; at?: number; wait?: number }) {
  const at = o.at ?? T0
  const s = await handleStart(store, env, { secret, name }, '1.2.3.4', at)
  expect(s.status).toBe(200)
  return handleFinish(store, env, { secret, ticket: s.body.ticket, bounty: o.bounty, time: o.time, level: o.level ?? 3, copsDown: o.copsDown ?? 1 }, at + (o.wait ?? o.time * 1000 + 2000))
}

describe('getaway: tickets and scores', () => {
  it('a run goes start -> finish -> rank 1, and the board shows it', async () => {
    const r = await run(A, 'Hesham', { bounty: 1200, time: 60 })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ rank: 1, total: 1, improved: true, ahead: null, best: { bounty: 1200, time: 60 } })
    const pid = await pidOf(A)
    const b = await handleBoard(store, { date: '2026-11-29', pid }, T0)
    expect(b.body.top).toEqual([{ rank: 1, pid, name: 'Hesham', bounty: 1200, time: 60 }])
    expect(b.body.me).toEqual({ rank: 1, bounty: 1200, time: 60 })
    expect((b.body.weekTop as unknown[]).length).toBe(1)
    expect(b.body.week).toBe('2026-W48')
  })

  it('the rank and who is just ahead are right, and ties go to the faster pursuit', async () => {
    await run(A, 'Alice', { bounty: 3000, time: 90 })
    await run(B, 'Bob', { bounty: 2000, time: 70 })
    const c = await run('c'.repeat(32), 'Carol', { bounty: 2000, time: 50 }) // same bounty as Bob, faster
    expect(c.body).toMatchObject({ rank: 2, total: 3, ahead: { name: 'Alice', bounty: 3000 } })
    const bob = await run(B, 'Bob', { bounty: 100, time: 30 }) // a worse run does not replace his best
    expect(bob.body).toMatchObject({ rank: 3, improved: false, best: { bounty: 2000, time: 70 }, ahead: { name: 'Carol' } })
    const better = await run(B, 'Bob', { bounty: 4000, time: 100 })
    expect(better.body).toMatchObject({ rank: 1, improved: true, ahead: null })
  })

  it('refuses a tampered ticket, somebody else’s secret, a reused ticket and an old day', async () => {
    const s = await handleStart(store, env, { secret: A, name: 'Alice' }, 'ip', T0)
    const ticket = s.body.ticket as string
    const ok = { bounty: 500, time: 60, level: 2, copsDown: 0 }
    const at = T0 + 62_000
    expect((await handleFinish(store, env, { ...ok, secret: A, ticket: ticket.slice(0, -2) + 'xx' }, at)).status).toBe(403)
    expect((await handleFinish(store, env, { ...ok, secret: A, ticket: 'x' + ticket }, at)).status).toBe(403)
    expect((await handleFinish(store, env, { ...ok, secret: B, ticket }, at)).status).toBe(403)
    expect((await handleFinish(store, { secret: 'another-server' }, { ...ok, secret: A, ticket }, at)).status).toBe(403)
    expect((await handleFinish(store, env, { ...ok, secret: A, ticket }, at)).status).toBe(200)
    expect((await handleFinish(store, env, { ...ok, secret: A, ticket }, at)).status).toBe(409) // reuse
    // a run started late yesterday can still be sent the next morning, but not two days later
    const lateStart = Date.UTC(2026, 10, 29, 23, 50)
    const late = await handleStart(store, env, { secret: A, name: 'Alice' }, 'ip', lateStart)
    expect((await handleFinish(store, env, { ...ok, secret: A, ticket: late.body.ticket }, Date.UTC(2026, 10, 30, 0, 10))).status).toBe(200)
    const old = await handleStart(store, env, { secret: A, name: 'Alice' }, 'ip', T0)
    expect((await handleFinish(store, env, { ...ok, secret: A, ticket: old.body.ticket }, T0 + 40 * 3600 * 1000)).status).toBe(410)
  })

  it('refuses a bounty the game could not have paid, a run faster than the clock allows, and nonsense', async () => {
    expect((await run(A, 'Alice', { bounty: 999999, time: 60 })).status).toBe(422)
    expect((await run(A, 'Alice', { bounty: 500, time: 600, wait: 20_000 })).status).toBe(422) // claims 10 minutes after 20 seconds
    expect((await run(A, 'Alice', { bounty: -5, time: 60 })).status).toBe(400)
    expect((await run(A, 'Alice', { bounty: 500, time: 2 })).status).toBe(400)
    expect((await run(A, 'Alice', { bounty: Number.NaN, time: 60 })).status).toBe(400)
    expect((await run(A, 'Alice', { bounty: 500, time: 60, level: 9 })).status).toBe(400)
    // the honest ceiling: a long, high-heat pursuit with cops wrecked is fine
    expect(maxBounty(120, 6)).toBeGreaterThan(120 * 38 + 6 * 500)
    expect((await run(A, 'Alice', { bounty: 120 * 38 + 6 * 500, time: 120, copsDown: 6, level: 5 })).status).toBe(200)
  })

  it('names: 3-16 letters, digits and spaces, nothing rude', async () => {
    expect(cleanName('  Hesham   Afifi ')).toBe('Hesham Afifi')
    for (const n of ['ab', 'a'.repeat(17), 'bad<script>', '', 'Admin', 'fu ck', 123, null]) expect(cleanName(n as string)).toBeNull()
    expect((await handleStart(store, env, { secret: A, name: 'x' }, 'ip', T0)).status).toBe(400)
    expect((await handleStart(store, env, { secret: 'short', name: 'Alice' }, 'ip', T0)).status).toBe(400)
  })

  it('limits how many runs one player can start in a day', async () => {
    let last = 0
    for (let i = 0; i <= MAX_START_PER_PLAYER; i++) last = (await handleStart(store, env, { secret: A, name: 'Alice' }, `ip${i}`, T0)).status
    expect(last).toBe(429)
    expect((await handleStart(store, env, { secret: B, name: 'Bob' }, 'ip', T0)).status).toBe(200) // others are unaffected
  })

  it('score encoding and ISO weeks', () => {
    for (const [b, t] of [[0, 0], [1200, 60], [999999, 3599], [5, 9999]]) expect(decodeScore(encodeScore(b, t))).toEqual({ bounty: b, time: t })
    expect(encodeScore(1000, 90)).toBeGreaterThan(encodeScore(999, 1)) // bounty first
    expect(encodeScore(1000, 40)).toBeGreaterThan(encodeScore(1000, 90)) // then the faster run
    expect(isoWeek('2026-11-29')).toBe('2026-W48')
    expect(isoWeek('2026-11-30')).toBe('2026-W49')
    expect(isoWeek('2026-01-01')).toBe('2026-W01')
    expect(isoWeek('2025-12-29')).toBe('2026-W01')
    expect(isoWeek('2021-01-03')).toBe('2020-W53')
  })

  it('the HTTP layer: board is cacheable, finish needs POST, and without a store it says it is offline', async () => {
    const ctx = { store, secret: env.secret }
    const board = await route(new Request('http://x/api/getaway/board?date=2026-11-29'), 'board', ctx, T0)
    expect(board.status).toBe(200)
    expect(board.headers.get('Cache-Control')).toContain('s-maxage')
    expect((await route(new Request('http://x/api/getaway/finish'), 'finish', ctx, T0)).status).toBe(405)
    expect((await route(new Request('http://x/api/getaway/board'), 'board', null, T0)).status).toBe(503)
    const start = await route(new Request('http://x/api/getaway/start', { method: 'POST', body: JSON.stringify({ secret: A, name: 'Alice' }) }), 'start', ctx, T0)
    expect(start.status).toBe(200)
    expect(typeof (await start.json()).ticket).toBe('string')
    expect((await route(new Request('http://x/api/getaway/start', { method: 'POST', body: 'not json' }), 'start', ctx, T0)).status).toBe(500)
  })
})
