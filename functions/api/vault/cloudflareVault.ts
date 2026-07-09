import {
  AccessAuthError,
  authenticateAccessRequest,
  type AccessAuthEnv,
  type AccessIdentity,
} from './accessAuth'
import {
  DEFAULT_CLOUDFLARE_VAULT_PATH,
  deleteContent,
  ensureVaultSchema,
  getContent,
  getEntry,
  listContent,
  listEntries,
  renameFilename,
  renameTitle,
  saveContent,
  searchEntries,
  type D1Database,
} from './vaultStorage'

interface CloudflareVaultEnv extends AccessAuthEnv {
  TOLARIA_DB?: D1Database
}

interface JsonResponseInit {
  status?: number
}

type JsonBody = Record<string, unknown>

export async function handleVaultRequest(request: Request, env: CloudflareVaultEnv): Promise<Response> {
  const db = env.TOLARIA_DB
  if (!db) return json({ error: 'Missing TOLARIA_DB binding' }, { status: 500 })

  try {
    const identity = await authenticateAccessRequest(request, env)
    await ensureVaultSchema(db)
    return await routeVaultRequest(request, db, identity)
  } catch (error) {
    if (error instanceof AccessAuthError) return json({ error: error.message }, { status: error.status })
    const message = error instanceof Error ? error.message : 'Vault request failed'
    return json({ error: message }, { status: 500 })
  }
}

async function routeVaultRequest(request: Request, db: D1Database, identity: AccessIdentity): Promise<Response> {
  const route = vaultRoute(request.url)
  if (route === 'ping') return json({ ok: true })

  const body = await readJsonBody(request)
  const { ownerId } = identity
  switch (route) {
    case 'list':
      return json(await listEntries(db, ownerId, requiredVaultPath(body)))
    case 'content':
      return contentResponse(await getContent(db, ownerId, requiredString(body, 'path')))
    case 'all-content':
      return json(await listContent(db, ownerId, requiredVaultPath(body)))
    case 'entry':
      return nullableJson(await getEntry(db, ownerId, requiredString(body, 'path')))
    case 'search':
      return json(await searchEntries(
        db,
        ownerId,
        requiredVaultPath(body),
        requiredString(body, 'query'),
        body.exclude_frontmatter === true,
      ))
    case 'save':
      await saveContent(db, {
        content: requiredString(body, 'content'),
        ownerId,
        path: requiredString(body, 'path'),
        vaultPath: optionalString(body, 'vaultPath') ?? optionalString(body, 'vault_path'),
      })
      return json(null)
    case 'delete':
      return json(await deleteContent(db, ownerId, requiredString(body, 'path')))
    case 'rename':
      return json(await renameTitle(db, ownerId, {
        newTitle: requiredString(body, 'new_title'),
        oldPath: requiredString(body, 'old_path'),
        vaultPath: optionalString(body, 'vault_path'),
      }))
    case 'rename-filename':
      return json(await renameFilename(db, ownerId, {
        newFilenameStem: requiredString(body, 'new_filename_stem'),
        oldPath: requiredString(body, 'old_path'),
        vaultPath: optionalString(body, 'vault_path'),
      }))
    default:
      return json({ error: 'Unknown vault route' }, { status: 404 })
  }
}

function vaultRoute(url: string): string {
  const pathname = new URL(url).pathname
  return pathname.replace(/^\/api\/vault\/?/, '').replace(/\/$/, '') || 'ping'
}

async function readJsonBody(request: Request): Promise<JsonBody> {
  if (request.method === 'GET' || request.method === 'HEAD') return {}
  const text = await request.text()
  if (!text.trim()) return {}
  const parsed = JSON.parse(text) as unknown
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as JsonBody : {}
}

function requiredVaultPath(body: JsonBody): string {
  return optionalString(body, 'path') ?? optionalString(body, 'vault_path') ?? DEFAULT_CLOUDFLARE_VAULT_PATH
}

function requiredString(body: JsonBody, key: string): string {
  const value = optionalString(body, key)
  if (!value) throw new Error(`Missing ${key}`)
  return value
}

function optionalString(body: JsonBody, key: string): string | null {
  const value = body[key]
  return typeof value === 'string' && value.trim() ? value : null
}

function contentResponse(content: string | null): Response {
  return content === null
    ? json({ error: 'Note not found' }, { status: 404 })
    : json({ content })
}

function nullableJson(value: unknown): Response {
  return value === null ? json({ error: 'Note not found' }, { status: 404 }) : json(value)
}

function json(value: unknown, init: JsonResponseInit = {}): Response {
  return new Response(JSON.stringify(value), {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    status: init.status ?? 200,
  })
}
