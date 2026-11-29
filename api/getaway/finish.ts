import { ctxFromEnv, route } from '../../src/server/edge'

export const config = { runtime: 'edge' }

export default (req: Request): Promise<Response> => route(req, 'finish', ctxFromEnv())
