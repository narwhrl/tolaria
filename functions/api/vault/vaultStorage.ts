import { parseStoredNote, type StoredNoteRow, type WorkerVaultEntry } from './vaultMarkdown'

export type D1Value = string | number | null

export interface D1PreparedStatement {
  all<T>(): Promise<{ results?: T[] }>
  bind(...values: D1Value[]): D1PreparedStatement
  first<T>(): Promise<T | null>
  run(): Promise<unknown>
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement
}

export interface SearchResult {
  note_type: string | null
  path: string
  score: number
  snippet: string
  title: string
}

interface NoteWrite {
  content: string
  ownerId: string
  path: string
  vaultPath?: string | null
}

interface RenameTitleRequest {
  newTitle: string
  oldPath: string
  vaultPath?: string | null
}

interface RenameFilenameRequest {
  newFilenameStem: string
  oldPath: string
  vaultPath?: string | null
}

export const DEFAULT_CLOUDFLARE_VAULT_PATH = '/cloudflare/tolaria'

const STARTER_NOTES = [
  {
    filename: 'welcome-to-tolaria.md',
    content: `---
type: Project
status: Active
tags: [Cloudflare, Web]
related_to:
  - "[[cloudflare-workers]]"
---

# Welcome to Tolaria Web

This Cloudflare build stores Markdown notes in D1 and serves the existing browser-mode Tolaria UI through Pages Functions.

- Edit this note and save it to verify D1 writes.
- Create more notes from the command palette or plus button.
- Desktop-only features such as local Git, filesystem watching, native windows, and CLI agents are intentionally degraded in the web build.
`,
  },
  {
    filename: 'cloudflare-workers.md',
    content: `---
type: Note
status: Active
---

# Cloudflare Workers

The first web backend implements the existing /api/vault protocol with a D1-backed note store.
`,
  },
]

export async function ensureVaultSchema(db: D1Database): Promise<void> {
  await db.prepare(`CREATE TABLE IF NOT EXISTS notes (
    owner_id TEXT NOT NULL,
    vault_path TEXT NOT NULL,
    path TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    modified_at INTEGER NOT NULL,
    PRIMARY KEY (owner_id, vault_path, path)
  )`)
    .run()
  await db.prepare('CREATE INDEX IF NOT EXISTS idx_notes_owner_vault_modified ON notes (owner_id, vault_path, modified_at DESC)')
    .run()
}

export async function listEntries(db: D1Database, ownerId: string, vaultPath: string): Promise<WorkerVaultEntry[]> {
  await seedVaultIfEmpty(db, ownerId, vaultPath)
  const rows = await listRows(db, ownerId, vaultPath)
  return rows.map(parseStoredNote)
}

export async function getEntry(db: D1Database, ownerId: string, path: string): Promise<WorkerVaultEntry | null> {
  const row = await getRowByPath(db, ownerId, path)
  return row ? parseStoredNote(row) : null
}

export async function getContent(db: D1Database, ownerId: string, path: string): Promise<string | null> {
  const row = await getRowByPath(db, ownerId, path)
  return row?.content ?? null
}

export async function listContent(db: D1Database, ownerId: string, vaultPath: string): Promise<Record<string, string>> {
  await seedVaultIfEmpty(db, ownerId, vaultPath)
  const rows = await listRows(db, ownerId, vaultPath)
  return Object.fromEntries(rows.map((row) => [row.path, row.content]))
}

export async function searchEntries(
  db: D1Database,
  ownerId: string,
  vaultPath: string,
  query: string,
  excludeFrontmatter: boolean,
): Promise<SearchResult[]> {
  const needle = query.trim().toLowerCase()
  if (!needle) return []

  const rows = await listRows(db, ownerId, vaultPath)
  return rows
    .map((row) => ({ entry: parseStoredNote(row), row }))
    .filter(({ entry, row }) => {
      const content = excludeFrontmatter ? row.content.replace(/^---[\s\S]*?\n---\n?/, '') : row.content
      return entry.title.toLowerCase().includes(needle) || content.toLowerCase().includes(needle)
    })
    .slice(0, 20)
    .map(({ entry }) => ({
      note_type: entry.isA,
      path: entry.path,
      score: 1,
      snippet: entry.snippet,
      title: entry.title,
    }))
}

export async function saveContent(db: D1Database, request: NoteWrite): Promise<void> {
  const existing = await getRowByPath(db, request.ownerId, request.path)
  const vaultPath = existing?.vault_path ?? request.vaultPath ?? inferVaultPath(request.path)
  const now = currentUnixSeconds()
  await db.prepare(`INSERT INTO notes (owner_id, vault_path, path, content, created_at, modified_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(owner_id, vault_path, path) DO UPDATE SET content = excluded.content, modified_at = excluded.modified_at`)
    .bind(request.ownerId, vaultPath, request.path, request.content, existing?.created_at ?? now, now)
    .run()
}

export async function deleteContent(db: D1Database, ownerId: string, path: string): Promise<string> {
  await db.prepare('DELETE FROM notes WHERE owner_id = ? AND path = ?').bind(ownerId, path).run()
  return path
}

export async function renameTitle(
  db: D1Database,
  ownerId: string,
  request: RenameTitleRequest,
): Promise<{ new_path: string; updated_files: number }> {
  const row = await requireRow(db, ownerId, request.oldPath)
  const oldTitle = parseStoredNote(row).title
  const newPath = siblingMarkdownPath(request.oldPath, slugifyTitle(request.newTitle))
  const content = replaceFirstHeading(row.content, request.newTitle)
  await moveRow(db, row, newPath, content)
  const updatedFiles = await updateWikilinks(db, {
    excludePath: newPath,
    newPath,
    oldPath: request.oldPath,
    oldTitle,
    ownerId,
    vaultPath: request.vaultPath ?? row.vault_path,
  })
  return { new_path: newPath, updated_files: updatedFiles }
}

export async function renameFilename(
  db: D1Database,
  ownerId: string,
  request: RenameFilenameRequest,
): Promise<{ new_path: string; updated_files: number }> {
  const row = await requireRow(db, ownerId, request.oldPath)
  const stem = validateFilenameStem(request.newFilenameStem)
  const newPath = siblingMarkdownPath(request.oldPath, stem)
  const existing = await getRowByPath(db, ownerId, newPath)
  if (existing && newPath !== request.oldPath) throw new Error('A note with that name already exists')

  const oldTitle = parseStoredNote(row).title
  await moveRow(db, row, newPath, row.content)
  const updatedFiles = await updateWikilinks(db, {
    excludePath: newPath,
    newPath,
    oldPath: request.oldPath,
    oldTitle,
    ownerId,
    vaultPath: request.vaultPath ?? row.vault_path,
  })
  return { new_path: newPath, updated_files: updatedFiles }
}

async function seedVaultIfEmpty(db: D1Database, ownerId: string, vaultPath: string): Promise<void> {
  const existing = await db.prepare('SELECT COUNT(*) AS count FROM notes WHERE owner_id = ? AND vault_path = ?')
    .bind(ownerId, vaultPath)
    .first<{ count: number }>()
  if ((existing?.count ?? 0) > 0) return

  const now = currentUnixSeconds()
  for (const note of STARTER_NOTES) {
    await db.prepare(`INSERT INTO notes (owner_id, vault_path, path, content, created_at, modified_at)
      VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(ownerId, vaultPath, joinVaultPath(vaultPath, note.filename), note.content, now, now)
      .run()
  }
}

async function listRows(db: D1Database, ownerId: string, vaultPath: string): Promise<StoredNoteRow[]> {
  const result = await db.prepare(`SELECT owner_id, vault_path, path, content, created_at, modified_at
    FROM notes
    WHERE owner_id = ? AND vault_path = ?
    ORDER BY path COLLATE NOCASE`)
    .bind(ownerId, vaultPath)
    .all<StoredNoteRow>()
  return result.results ?? []
}

async function getRowByPath(db: D1Database, ownerId: string, path: string): Promise<StoredNoteRow | null> {
  return db.prepare(`SELECT owner_id, vault_path, path, content, created_at, modified_at
    FROM notes
    WHERE owner_id = ? AND path = ?
    LIMIT 1`)
    .bind(ownerId, path)
    .first<StoredNoteRow>()
}

async function requireRow(db: D1Database, ownerId: string, path: string): Promise<StoredNoteRow> {
  const row = await getRowByPath(db, ownerId, path)
  if (!row) throw new Error('Note not found')
  return row
}

async function moveRow(db: D1Database, row: StoredNoteRow, newPath: string, content: string): Promise<void> {
  const now = currentUnixSeconds()
  await db.prepare('DELETE FROM notes WHERE owner_id = ? AND vault_path = ? AND path = ?')
    .bind(row.owner_id, row.vault_path, row.path)
    .run()
  await db.prepare(`INSERT INTO notes (owner_id, vault_path, path, content, created_at, modified_at)
    VALUES (?, ?, ?, ?, ?, ?)`)
    .bind(row.owner_id, row.vault_path, newPath, content, row.created_at, now)
    .run()
}

interface WikilinkUpdateRequest {
  excludePath: string
  newPath: string
  oldPath: string
  oldTitle: string
  ownerId: string
  vaultPath: string
}

async function updateWikilinks(db: D1Database, request: WikilinkUpdateRequest): Promise<number> {
  const rows = await listRows(db, request.ownerId, request.vaultPath)
  const oldTargets = legacyWikilinkTargets(request)
  const newTarget = relativeStem(request.vaultPath, request.newPath)
  let updatedFiles = 0

  for (const row of rows) {
    if (row.path === request.excludePath) continue
    const content = replaceWikilinks(row.content, oldTargets, newTarget)
    if (content === row.content) continue
    await saveContent(db, { content, ownerId: request.ownerId, path: row.path, vaultPath: row.vault_path })
    updatedFiles += 1
  }
  return updatedFiles
}

function legacyWikilinkTargets(request: Pick<WikilinkUpdateRequest, 'oldPath' | 'oldTitle' | 'vaultPath'>): Set<string> {
  const oldStem = relativeStem(request.vaultPath, request.oldPath)
  const oldFilenameStem = filenameStem(request.oldPath)
  return new Set([request.oldTitle, oldStem, oldFilenameStem].filter(Boolean))
}

function replaceWikilinks(content: string, oldTargets: Set<string>, newTarget: string): string {
  return content.replace(/\[\[([^\]|]+)(\|[^\]]*)?\]\]/g, (match, target: string, alias: string | undefined) => (
    oldTargets.has(target) ? `[[${newTarget}${alias ?? ''}]]` : match
  ))
}

function replaceFirstHeading(content: string, title: string): string {
  if (/^# .+$/m.test(content)) return content.replace(/^# .+$/m, `# ${title}`)
  return `${content.trimEnd()}\n\n# ${title}\n`
}

function validateFilenameStem(value: string): string {
  const stem = value.trim().replace(/\.md$/i, '')
  if (!stem || stem === '.' || stem === '..' || stem.includes('/') || stem.includes('\\')) {
    throw new Error('Invalid filename')
  }
  return stem
}

function siblingMarkdownPath(path: string, stem: string): string {
  const parent = path.slice(0, path.lastIndexOf('/'))
  return `${parent}/${stem}.md`
}

function joinVaultPath(vaultPath: string, filename: string): string {
  return `${vaultPath.replace(/\/+$/, '')}/${filename.replace(/^\/+/, '')}`
}

function inferVaultPath(path: string): string {
  const separator = path.lastIndexOf('/')
  return separator > 0 ? path.slice(0, separator) : DEFAULT_CLOUDFLARE_VAULT_PATH
}

function relativeStem(vaultPath: string, path: string): string {
  const root = `${vaultPath.replace(/\/+$/, '')}/`
  const relativePath = path.startsWith(root) ? path.slice(root.length) : path.split('/').pop() ?? path
  return relativePath.replace(/\.md$/i, '')
}

function filenameStem(path: string): string {
  return (path.split('/').pop() ?? path).replace(/\.md$/i, '')
}

function slugifyTitle(title: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')
  if (!slug) throw new Error('Invalid title')
  return slug
}

function currentUnixSeconds(): number {
  return Math.floor(Date.now() / 1000)
}
