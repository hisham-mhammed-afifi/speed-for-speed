import { handleBoard, handleFinish, handleStart } from './getaway'
import { MemoryStore, UpstashStore } from './store'
import type { Store } from './store'

// One place that turns a Request into a leaderboard answer: the Vercel edge functions in /api, and the Vite dev server, both call route().

export type Which = 'start' | 'finish' | 'board'

export interface Ctx {
  store: Store
  secret: string
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })

/** The real store from the environment (Upstash through Vercel's KV integration), or null when it is not set up yet. */
export function ctxFromEnv(): Ctx | null {
  const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {}
  const url = env.KV_REST_API_URL ?? env.UPSTASH_REDIS_REST_URL
  const token = env.KV_REST_API_TOKEN ?? env.UPSTASH_REDIS_REST_TOKEN
  const secret = env.LEADERBOARD_SECRET
  return url && token && secret ? { store: new UpstashStore(url, token), secret } : null
}

/** a store that lives as long as the dev server */
let devStore: MemoryStore | null = null
export const devCtx = (): Ctx => ({ store: (devStore ??= new MemoryStore()), secret: 'dev-secret-not-for-production' })

export async function route(req: Request, which: Which, ctx: Ctx | null, now = Date.now()): Promise<Response> {
  if (!ctx) return json(503, { error: 'offline' })
  try {
    if (which === 'board') {
      const q = new URL(req.url).searchParams
      const r = await handleBoard(ctx.store, { date: q.get('date'), pid: q.get('pid') }, now)
      return json(r.status, r.body, { 'Cache-Control': 'public, s-maxage=10, stale-while-revalidate=30' })
    }
    if (req.method !== 'POST') return json(405, { error: 'POST only' })
    const body = (await req.json()) as Record<string, unknown>
    const ip = (req.headers.get('x-forwarded-for') ?? 'unknown').split(',')[0].trim()
    const r = which === 'start' ? await handleStart(ctx.store, ctx, body, ip, now) : await handleFinish(ctx.store, ctx, body, now)
    return json(r.status, r.body)
  } catch {
    return json(500, { error: 'server error' })
  }
}
