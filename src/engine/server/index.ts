import type { Project } from 'ts-morph'
import type { Entry } from '../entries/index.js'
import { discoverExpress } from './express.js'
import { discoverNest } from './nest.js'
import { discoverFastify, type FastifyInstances } from './fastify.js'
import { discoverKoa } from './koa.js'
import { discoverTrpc } from './trpc.js'

/** Express, Fastify, Koa, tRPC and Nest.js routes, for the stack ids that are on. */
export function discoverServerRoutes(project: Project, enabled: ReadonlySet<string>, symbolHashes: Record<string, string>, fastify?: FastifyInstances): Entry[] {
  return [
    ...(enabled.has('express') ? discoverExpress(project, symbolHashes) : []),
    ...(enabled.has('fastify') ? discoverFastify(project, symbolHashes, fastify) : []),
    ...(enabled.has('koa') ? discoverKoa(project, symbolHashes) : []),
    ...(enabled.has('trpc') ? discoverTrpc(project, symbolHashes) : []),
    ...(enabled.has('nestjs') ? discoverNest(project, symbolHashes) : []),
  ]
}
