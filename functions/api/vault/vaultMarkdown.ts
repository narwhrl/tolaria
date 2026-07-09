export interface StoredNoteRow {
  content: string
  created_at: number
  modified_at: number
  owner_id: string
  path: string
  vault_path: string
}

export type VaultPropertyValue = string | number | boolean | null | Array<string | number | boolean>

export interface WorkerVaultEntry {
  aliases: string[]
  archived: boolean
  belongsTo: string[]
  color: string | null
  createdAt: number | null
  favorite: boolean
  favoriteIndex: number | null
  fileKind: 'markdown' | 'text' | 'binary'
  fileSize: number
  filename: string
  hasH1: boolean
  icon: string | null
  isA: string | null
  listPropertiesDisplay: string[]
  modifiedAt: number | null
  noteWidth: string | null
  order: number | null
  organized: boolean
  outgoingLinks: string[]
  path: string
  properties: Record<string, VaultPropertyValue>
  relatedTo: string[]
  relationships: Record<string, string[]>
  sidebarLabel: string | null
  snippet: string
  sort: string | null
  status: string | null
  template: string | null
  title: string
  trashed: boolean
  trashedAt: number | null
  view: string | null
  visible: boolean | null
  wordCount: number
}

interface ParsedFrontmatter {
  body: string
  fields: Record<string, VaultPropertyValue>
}

const DEDICATED_KEYS = new Set([
  '_archived',
  '_display',
  '_favorite',
  '_favorite_index',
  '_icon',
  '_list_properties_display',
  '_order',
  '_organized',
  '_sidebar_label',
  '_sort',
  '_width',
  'aliases',
  'archived',
  'belongs to',
  'belongs_to',
  'color',
  'icon',
  'is a',
  'is_a',
  'order',
  'related to',
  'related_to',
  'sidebar label',
  'sidebar_label',
  'sort',
  'status',
  'template',
  'title',
  'type',
  'view',
  'visible',
  'width',
])

export function parseStoredNote(row: StoredNoteRow): WorkerVaultEntry {
  const parsed = parseFrontmatter(row.content)
  const title = noteTitle(row.path, parsed)
  const body = parsed.body
  const fields = parsed.fields
  return {
    aliases: stringList(fields.aliases),
    archived: booleanValue(fields._archived ?? fields.archived) ?? false,
    belongsTo: relationshipList(fields.belongs_to ?? fields['belongs to']),
    color: stringValue(fields.color),
    createdAt: row.created_at,
    favorite: booleanValue(fields._favorite) ?? false,
    favoriteIndex: numberValue(fields._favorite_index),
    fileKind: fileKind(row.path),
    fileSize: row.content.length,
    filename: filenameFromPath(row.path),
    hasH1: firstNonEmptyLine(body).startsWith('# '),
    icon: stringValue(fields._icon ?? fields.icon),
    isA: stringValue(fields.type ?? fields.is_a ?? fields['is a']),
    listPropertiesDisplay: stringList(fields._list_properties_display),
    modifiedAt: row.modified_at,
    noteWidth: stringValue(fields._width ?? fields.width),
    order: numberValue(fields._order ?? fields.order),
    organized: booleanValue(fields._organized) ?? false,
    outgoingLinks: wikilinkTargets(body),
    path: row.path,
    properties: noteProperties(fields),
    relatedTo: relationshipList(fields.related_to ?? fields['related to']),
    relationships: relationshipsFromFields(fields),
    sidebarLabel: stringValue(fields._sidebar_label ?? fields.sidebar_label ?? fields['sidebar label']),
    snippet: snippetFromBody(body),
    sort: stringValue(fields._sort ?? fields.sort),
    status: stringValue(fields.status),
    template: stringValue(fields.template),
    title,
    trashed: false,
    trashedAt: null,
    view: stringValue(fields.view),
    visible: booleanValue(fields.visible),
    wordCount: wordCount(body),
  }
}

export function parseFrontmatter(content: string): ParsedFrontmatter {
  const normalized = content.replace(/\r\n/g, '\n')
  if (!normalized.startsWith('---\n')) return { body: content, fields: {} }

  const closeIndex = normalized.indexOf('\n---', 4)
  if (closeIndex === -1) return { body: content, fields: {} }

  const frontmatter = normalized.slice(4, closeIndex)
  const body = normalized.slice(closeIndex + 4).replace(/^\n/, '')
  return { body, fields: parseYamlSubset(frontmatter) }
}

export function wikilinkTargets(value: string): string[] {
  const targets = new Set<string>()
  for (const match of value.matchAll(/\[\[([^\]]+)\]\]/g)) {
    const target = match[1]?.split('|', 1)[0]?.trim()
    if (target) targets.add(target)
  }
  return [...targets]
}

function parseYamlSubset(source: string): Record<string, VaultPropertyValue> {
  const fields: Record<string, VaultPropertyValue> = {}
  const lines = source.split('\n')

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (!line || line.trimStart().startsWith('#')) continue

    const match = /^([A-Za-z0-9_ -]+):(.*)$/.exec(line)
    if (!match) continue

    const key = match[1]?.trim()
    const rawValue = match[2] ?? ''
    if (!key) continue

    if (rawValue.trim()) {
      fields[key] = parseScalarOrFlowList(rawValue.trim())
      continue
    }

    const items: Array<string | number | boolean> = []
    while (index + 1 < lines.length) {
      const next = lines[index + 1]
      const itemMatch = /^\s+-\s*(.*)$/.exec(next)
      if (!itemMatch) break
      index += 1
      const value = parseScalar(itemMatch[1] ?? '')
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        items.push(value)
      }
    }
    fields[key] = items.length > 0 ? items : null
  }

  return fields
}

function parseScalarOrFlowList(value: string): VaultPropertyValue {
  if (!value.startsWith('[') || !value.endsWith(']')) return parseScalar(value)

  const inner = value.slice(1, -1).trim()
  if (!inner) return []
  return inner.split(',').map((item) => parseScalar(item.trim())).filter(isArrayScalar)
}

function parseScalar(value: string): string | number | boolean | null {
  const trimmed = value.trim()
  if (!trimmed || trimmed === 'null') return null
  if (trimmed === 'true') return true
  if (trimmed === 'false') return false
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed)
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

function isArrayScalar(value: VaultPropertyValue): value is string | number | boolean {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
}

function noteTitle(path: string, parsed: ParsedFrontmatter): string {
  const heading = parsed.body.match(/^#\s+(.+)$/m)?.[1]?.trim()
  return heading || stringValue(parsed.fields.title) || titleFromPath(path)
}

function titleFromPath(path: string): string {
  return filenameFromPath(path)
    .replace(/\.[^.]+$/, '')
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

function filenameFromPath(path: string): string {
  return path.split('/').filter(Boolean).pop() ?? path
}

function stringValue(value: VaultPropertyValue | undefined): string | null {
  return typeof value === 'string' ? value : null
}

function numberValue(value: VaultPropertyValue | undefined): number | null {
  return typeof value === 'number' ? value : null
}

function booleanValue(value: VaultPropertyValue | undefined): boolean | null {
  return typeof value === 'boolean' ? value : null
}

function stringList(value: VaultPropertyValue | undefined): string[] {
  if (typeof value === 'string') return [value]
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => typeof item === 'string' ? [item] : [])
}

function relationshipList(value: VaultPropertyValue | undefined): string[] {
  return stringList(value).flatMap((item) => wikilinkTargets(item).map((target) => `[[${target}]]`))
}

function relationshipsFromFields(fields: Record<string, VaultPropertyValue>): Record<string, string[]> {
  const relationships: Record<string, string[]> = {}
  for (const [key, value] of Object.entries(fields)) {
    const links = stringList(value).flatMap(wikilinkTargets)
    if (links.length > 0) relationships[humanizeKey(key)] = links.map((target) => `[[${target}]]`)
  }
  return relationships
}

function noteProperties(fields: Record<string, VaultPropertyValue>): Record<string, VaultPropertyValue> {
  const properties: Record<string, VaultPropertyValue> = {}
  for (const [key, value] of Object.entries(fields)) {
    if (DEDICATED_KEYS.has(key.toLowerCase())) continue
    if (stringList(value).some((item) => wikilinkTargets(item).length > 0)) continue
    properties[humanizeKey(key)] = value
  }
  return properties
}

function humanizeKey(key: string): string {
  return key
    .replace(/^_+/, '')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase())
}

function firstNonEmptyLine(value: string): string {
  return value.split('\n').find((line) => line.trim())?.trim() ?? ''
}

function snippetFromBody(body: string): string {
  return body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`~[\]()-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
}

function wordCount(body: string): number {
  const words = body.trim().match(/\S+/g)
  return words?.length ?? 0
}

function fileKind(path: string): 'markdown' | 'text' | 'binary' {
  const lowerPath = path.toLowerCase()
  if (lowerPath.endsWith('.md') || lowerPath.endsWith('.markdown')) return 'markdown'
  if (/\.(txt|json|ya?ml|csv|ts|tsx|js|jsx|css|html|xml)$/i.test(lowerPath)) return 'text'
  return 'binary'
}
