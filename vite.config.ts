/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import type { Plugin } from 'vite'

/** In `npm run dev` the /api/getaway/* endpoints run in-process on an in-memory store, so the daily leaderboard works with no account. */
function devApi(): Plugin {
  return {
    name: 'heatline-dev-api',
    configureServer(server) {
      server.middlewares.use('/api/getaway', async (req, res) => {
        const which = (req.url ?? '').split('?')[0].replace(/^\//, '')
        if (which !== 'start' && which !== 'finish' && which !== 'board') {
          res.statusCode = 404
          res.end()
          return
        }
        const edge = (await server.ssrLoadModule('/src/server/edge.ts')) as { route: (req: Request, which: string, ctx: unknown) => Promise<Response>; devCtx: () => unknown }
        const chunks: Buffer[] = []
        for await (const c of req) chunks.push(c as Buffer)
        const request = new Request('http://localhost' + (req.originalUrl ?? req.url ?? ''), {
          method: req.method,
          headers: req.headers as Record<string, string>,
          body: req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks),
        })
        const out = await edge.route(request, which, edge.devCtx())
        res.statusCode = out.status
        out.headers.forEach((v: string, k: string) => res.setHeader(k, v))
        res.end(await out.text())
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), devApi()],
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    testTimeout: 60_000, // the whole-town simulations take several seconds on a slow machine
  },
})
