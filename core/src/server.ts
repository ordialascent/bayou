// One HTTP server: the MCP endpoint for agents, a JSON API for the canvas,
// and the canvas itself as static files.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { timingSafeEqual } from 'node:crypto'
import { extname, join, normalize, resolve } from 'node:path'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { Bayou } from './engine.ts'
import { createMcpServer } from './mcp.ts'
import { createProject, listProjects, nextId, saveProject, validate, type ProjectDoc } from './project.ts'

export interface ServeOptions {
  bayou: Bayou
  /** When set, every request must carry it. Without it Bayou should only listen on localhost. */
  token?: string
  /** Built canvas files. */
  webDir: string
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
}

class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function body(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req) {
    size += c.length
    if (size > 5_000_000) throw new HttpError(413, 'request too large')
    chunks.push(c)
  }
  if (!chunks.length) return undefined
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new HttpError(400, 'body is not valid JSON')
  }
}

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))

export function createHttpServer(opts: ServeOptions): Server {
  const { bayou, token } = opts
  const webDir = resolve(opts.webDir)
  const json = (res: ServerResponse, status: number, value: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(JSON.stringify(value))
  }

  const projectView = (name: string) => {
    const { dir, ...p } = bayou.project(name)
    return { ...p, nextId: nextId(p) }
  }

  async function api(req: IncomingMessage, res: ServerResponse, parts: string[]): Promise<void> {
    const ws = bayou.opts.workspace
    const method = req.method ?? 'GET'
    if (parts[0] !== 'projects') throw new HttpError(404, 'not found')
    if (parts.length === 1) {
      if (method === 'GET') return json(res, 200, listProjects(ws))
      if (method === 'POST') {
        const b = await body(req)
        try {
          createProject(ws, String(b?.name ?? ''), String(b?.prefix ?? ''), b?.timezone)
        } catch (e: any) {
          throw new HttpError(400, e.message)
        }
        return json(res, 201, projectView(b.name))
      }
    }
    const name = decodeURIComponent(parts[1] ?? '')
    if (!listProjects(ws).includes(name)) throw new HttpError(404, `no project "${name}"`)
    if (parts.length === 2) {
      if (method === 'GET') return json(res, 200, projectView(name))
      if (method === 'PUT') {
        const b = (await body(req)) as { doc: ProjectDoc; version?: string }
        if (!b?.doc || b.doc.name !== name) throw new HttpError(400, 'body must be {doc, version} for this project')
        // Refuse to overwrite text that changed on disk since the canvas loaded it.
        if (b.version && b.version !== bayou.project(name).version)
          throw new HttpError(409, 'The project files changed since you opened them. Reload to see the new version.')
        const structural = validate(b.doc).filter((m) => /must|twice|unknown type|needs a "key"/.test(m))
        if (structural.length) throw new HttpError(400, structural.join('\n'))
        saveProject(ws, b.doc)
        const view = projectView(name)
        try {
          bayou.tablesOf(bayou.project(name))
        } catch (e: any) {
          view.problems.push(e.message)
        }
        return json(res, 200, view)
      }
    }
    if (parts[2] === 'runs' && method === 'GET') return json(res, 200, bayou.runs(name))
    if (parts[2] === 'tables' && parts[3] && method === 'GET') {
      try {
        const tables = bayou.tablesOf(bayou.project(name))
        const table = decodeURIComponent(parts[3])
        return json(res, 200, { columns: tables.table(table).readable, rows: tables.find(table, {}, { limit: 100 }) })
      } catch (e: any) {
        throw new HttpError(400, e.message)
      }
    }
    throw new HttpError(404, 'not found')
  }

  async function mcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST', 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null }))
      return
    }
    // Stateless: runs live in the database, so any request can be served on its own.
    const server = createMcpServer(bayou)
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.on('close', () => {
      void transport.close()
      void server.close()
    })
    await server.connect(transport)
    await transport.handleRequest(req, res, await body(req))
  }

  function file(res: ServerResponse, path: string): void {
    let target = normalize(join(webDir, path))
    if (!target.startsWith(webDir)) throw new HttpError(403, 'forbidden')
    if (!existsSync(target) || statSync(target).isDirectory()) target = join(webDir, 'index.html')
    if (!existsSync(target)) throw new HttpError(404, 'The canvas is not built yet. Run: npm run build')
    res.writeHead(200, {
      'content-type': MIME[extname(target)] ?? 'application/octet-stream',
      'cache-control': target.includes(`${join(webDir, 'assets')}`) ? 'public, max-age=31536000, immutable' : 'no-cache',
    })
    res.end(readFileSync(target))
  }

  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://x')
      let parts = url.pathname.split('/').filter(Boolean)
      // The token may come as a Bearer header, or as /t/<token>/... for clients that cannot send headers.
      let given = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]
      if (parts[0] === 't' && parts[1]) {
        given = decodeURIComponent(parts[1])
        parts = parts.slice(2)
      }
      const authorised = !token || (given != null && same(given, token))
      if (parts[0] === 'mcp' || parts[0] === 'api') {
        if (!authorised) throw new HttpError(401, 'missing or wrong access token')
        if (parts[0] === 'mcp') return await mcp(req, res)
        return await api(req, res, parts.slice(1))
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'method not allowed')
      file(res, parts.join('/'))
    } catch (e: any) {
      const status = e instanceof HttpError ? e.status : e?.constructor?.name === 'BayouError' ? 400 : 500
      if (status === 500) console.error(e)
      if (!res.headersSent) json(res, status, { error: status === 500 ? 'internal error' : e.message })
      else res.end()
    }
  })
}
