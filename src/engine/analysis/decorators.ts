import type { Walker } from './walker.js'
import { alternatives, settle, unknown, type Frame, type Value } from './values.js'

/** A Fastify server, or the instance a plugin is given. */
export const fastifyInstance: Value = { kind: 'external', module: 'fastify', name: 'instance' }

/** The reply of a route, in projects that decorate it. */
export const fastifyReply: Value = { kind: 'external', module: 'fastify', name: 'reply' }

export const isReply = (value: Value) => value.kind === 'external' && value.module === 'fastify' && value.name === 'reply'

/** A function given to `decorateReply`, run with the reply as `this`. Undefined for anything else on the reply. */
export function replyDecorator(walk: Walker, receiver: Value, key: string, frame: Frame): Frame[] | undefined {
  const node = walk.context.fastify?.replies.get(key)
  return node && walk.eval(node, { ...frame, receiver: undefined }).map(path => {
    const done = { ...path, receiver: frame.receiver }
    if (done.kind === 'next') done.value = done.value.kind === 'fn' ? { ...done.value, receiver } : unknown
    return done
  })
}

/** Fastify's own members, and `httpErrors` from `@fastify/sensible`: none of them reaches data. Anything else is a decorator. */
const own = new Set(['get', 'head', 'post', 'put', 'patch', 'delete', 'options', 'trace', 'all', 'route', 'register', 'decorate', 'decorateRequest', 'decorateReply',
  'hasDecorator', 'hasRequestDecorator', 'hasReplyDecorator', 'addHook', 'addSchema', 'getSchema', 'getSchemas', 'setErrorHandler', 'setNotFoundHandler',
  'setValidatorCompiler', 'setSerializerCompiler', 'setReplySerializer', 'setSchemaController', 'setSchemaErrorFormatter', 'validatorCompiler', 'serializerCompiler',
  'addContentTypeParser', 'hasContentTypeParser', 'removeContentTypeParser', 'removeAllContentTypeParsers', 'getDefaultJsonParser', 'defaultTextParser',
  'inject', 'listen', 'ready', 'close', 'after', 'log', 'server', 'addresses', 'listeningOrigin', 'hasRoute', 'findRoute', 'printRoutes', 'printPlugins', 'hasPlugin',
  'version', 'prefix', 'pluginName', 'initialConfig', 'withTypeProvider', 'errorHandler', 'childLoggerFactory', 'setChildLoggerFactory', 'setGenReqId', 'genReqId',
  'supportedMethods', 'addHttpMethod', 'addConstraintStrategy', 'hasConstraintStrategy', 'httpErrors'])

/** `fastify()` and `app.withTypeProvider()` give the server itself. */
export function makesInstance(target: Value) {
  if (target.kind === 'external') return target.module === 'fastify' && ['default', 'fastify', '*'].includes(target.name ?? 'default')
  return target.kind === 'method' && target.name === 'withTypeProvider' && isInstance(target.receiver)
}

function isInstance(value: Value) {
  return value.kind === 'external' && value.module === 'fastify' && (value.name === 'instance' || value.name === 'request.server')
}

/** What `fastify.decorate(key, value)` put on the server: unknown when Pabalu can't tell, so calls on it are flagged. Undefined for Fastify's own members. */
export function decorator(walk: Walker, receiver: Value, key: string, frame: Frame): Frame[] | undefined {
  if (!isInstance(receiver)) return
  const node = walk.context.fastify?.decorators.get(key)
  if (!node) return own.has(key) ? undefined : [settle(frame, unknown)]
  const known = frame.env.get(node)
  if (known) return [settle(frame, known)]
  if (walk.active.has(node) || walk.active.size >= 45) return [settle(frame, unknown)]
  walk.active.add(node)
  try {
    return walk.eval(node, { ...frame, receiver: undefined }).map(path => {
      const done = { ...path, receiver: frame.receiver }
      if (done.kind !== 'next') return done
      // `decorate('user', null)` only reserves the name: something else fills it in later.
      if (alternatives(done.value).some(value => value.kind === 'primitive')) done.value = unknown
      // Decorated once at start-up, so every read gives the same value.
      if (!walk.spent) done.env.set(node, done.value)
      return done
    })
  } finally {
    walk.active.delete(node)
  }
}
