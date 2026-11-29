// A tiny key-value / sorted-set store for the leaderboard. Production talks to Upstash Redis over its REST API (plain fetch, no package);
// development and the tests use MemoryStore, so nothing needs an account to run.

export interface ScoreRow {
  member: string
  score: number
}

export interface Store {
  /** set only if the key does not exist; true when it was set */
  setNx(key: string, value: string, ttlSec: number): Promise<boolean>
  get(key: string): Promise<string | null>
  set(key: string, value: string, ttlSec?: number): Promise<void>
  incr(key: string, ttlSec: number): Promise<number>
  /** add or raise a member's score: a lower score never replaces a higher one */
  zaddGt(key: string, score: number, member: string, ttlSec: number): Promise<void>
  zscore(key: string, member: string): Promise<number | null>
  /** 0-based position from the top, or null */
  zrevrank(key: string, member: string): Promise<number | null>
  zrevrange(key: string, start: number, stop: number): Promise<ScoreRow[]>
  zcard(key: string): Promise<number>
}

export class MemoryStore implements Store {
  private kv = new Map<string, string>()
  private z = new Map<string, Map<string, number>>()

  async setNx(key: string, value: string): Promise<boolean> {
    if (this.kv.has(key)) return false
    this.kv.set(key, value)
    return true
  }
  async get(key: string): Promise<string | null> {
    return this.kv.get(key) ?? null
  }
  async set(key: string, value: string): Promise<void> {
    this.kv.set(key, value)
  }
  async incr(key: string): Promise<number> {
    const n = Number(this.kv.get(key) ?? 0) + 1
    this.kv.set(key, String(n))
    return n
  }
  async zaddGt(key: string, score: number, member: string): Promise<void> {
    let m = this.z.get(key)
    if (!m) this.z.set(key, (m = new Map()))
    const old = m.get(member)
    if (old === undefined || score > old) m.set(member, score)
  }
  private sorted(key: string): ScoreRow[] {
    const m = this.z.get(key)
    if (!m) return []
    // like Redis: highest score first, ties by member in reverse lexical order
    return [...m].map(([member, score]) => ({ member, score })).sort((a, b) => b.score - a.score || (a.member < b.member ? 1 : a.member > b.member ? -1 : 0))
  }
  async zscore(key: string, member: string): Promise<number | null> {
    return this.z.get(key)?.get(member) ?? null
  }
  async zrevrank(key: string, member: string): Promise<number | null> {
    const i = this.sorted(key).findIndex((r) => r.member === member)
    return i < 0 ? null : i
  }
  async zrevrange(key: string, start: number, stop: number): Promise<ScoreRow[]> {
    return this.sorted(key).slice(start, stop + 1)
  }
  async zcard(key: string): Promise<number> {
    return this.z.get(key)?.size ?? 0
  }
}

export class UpstashStore implements Store {
  constructor(
    private url: string,
    private token: string,
  ) {}

  private async call<T>(path: string, body: unknown): Promise<T> {
    const res = await fetch(this.url + path, { method: 'POST', headers: { Authorization: `Bearer ${this.token}` }, body: JSON.stringify(body) })
    if (!res.ok) throw new Error('store ' + res.status)
    return (await res.json()) as T
  }
  private async cmd(...args: (string | number)[]): Promise<unknown> {
    const j = await this.call<{ result?: unknown; error?: string }>('', args)
    if (j.error) throw new Error(j.error)
    return j.result
  }
  private async pipe(cmds: (string | number)[][]): Promise<unknown[]> {
    const j = await this.call<{ result?: unknown; error?: string }[]>('/pipeline', cmds)
    return j.map((r) => {
      if (r.error) throw new Error(r.error)
      return r.result
    })
  }

  async setNx(key: string, value: string, ttlSec: number): Promise<boolean> {
    return (await this.cmd('SET', key, value, 'NX', 'EX', ttlSec)) === 'OK'
  }
  async get(key: string): Promise<string | null> {
    return ((await this.cmd('GET', key)) as string | null) ?? null
  }
  async set(key: string, value: string, ttlSec?: number): Promise<void> {
    await this.cmd(...(ttlSec ? ['SET', key, value, 'EX', ttlSec] : ['SET', key, value]))
  }
  async incr(key: string, ttlSec: number): Promise<number> {
    const r = await this.pipe([['INCR', key], ['EXPIRE', key, ttlSec, 'NX']])
    return Number(r[0])
  }
  async zaddGt(key: string, score: number, member: string, ttlSec: number): Promise<void> {
    await this.pipe([['ZADD', key, 'GT', score, member], ['EXPIRE', key, ttlSec]])
  }
  async zscore(key: string, member: string): Promise<number | null> {
    const r = await this.cmd('ZSCORE', key, member)
    return r === null || r === undefined ? null : Number(r)
  }
  async zrevrank(key: string, member: string): Promise<number | null> {
    const r = await this.cmd('ZREVRANK', key, member)
    return r === null || r === undefined ? null : Number(r)
  }
  async zrevrange(key: string, start: number, stop: number): Promise<ScoreRow[]> {
    const flat = (await this.cmd('ZREVRANGE', key, start, stop, 'WITHSCORES')) as string[]
    const out: ScoreRow[] = []
    for (let i = 0; i + 1 < flat.length; i += 2) out.push({ member: flat[i], score: Number(flat[i + 1]) })
    return out
  }
  async zcard(key: string): Promise<number> {
    return Number(await this.cmd('ZCARD', key))
  }
}
