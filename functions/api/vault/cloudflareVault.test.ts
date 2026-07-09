import { describe, expect, it } from 'vitest'
import { handleVaultRequest } from './cloudflareVault'
import type { D1Database, D1PreparedStatement, D1Value } from './vaultStorage'

interface MemoryRow {
  content: string
  created_at: number
  modified_at: number
  owner_id: string
  path: string
  vault_path: string
}

class MemoryStatement implements D1PreparedStatement {
  private readonly db: MemoryD1
  private readonly query: string
  private values: D1Value[] = []

  constructor(db: MemoryD1, query: string) {
    this.db = db
    this.query = query
  }

  bind(...values: D1Value[]): D1PreparedStatement {
    this.values = values
    return this
  }

  all<T>(): Promise<{ results?: T[] }> {
    return Promise.resolve({ results: this.db.all<T>(this.query, this.values) })
  }

  first<T>(): Promise<T | null> {
    return Promise.resolve(this.db.first<T>(this.query, this.values))
  }

  run(): Promise<unknown> {
    this.db.run(this.query, this.values)
    return Promise.resolve({})
  }
}

class MemoryD1 implements D1Database {
  readonly rows = new Map<string, MemoryRow>()

  prepare(query: string): D1PreparedStatement {
    return new MemoryStatement(this, query)
  }

  all<T>(query: string, values: D1Value[]): T[] {
    if (query.includes('WHERE owner_id = ? AND vault_path = ?')) {
      const ownerId = String(values[0])
      const vaultPath = String(values[1])
      return [...this.rows.values()]
        .filter((row) => row.owner_id === ownerId && row.vault_path === vaultPath)
        .sort((left, right) => left.path.localeCompare(right.path))
        .map((row) => ({ ...row }) as T)
    }
    return []
  }

  first<T>(query: string, values: D1Value[]): T | null {
    if (query.includes('COUNT(*)')) {
      const ownerId = String(values[0])
      const vaultPath = String(values[1])
      const count = [...this.rows.values()]
        .filter((row) => row.owner_id === ownerId && row.vault_path === vaultPath)
        .length
      return { count } as T
    }
    if (query.includes('WHERE owner_id = ? AND path = ?')) {
      const ownerId = String(values[0])
      const path = String(values[1])
      const row = [...this.rows.values()]
        .find((candidate) => candidate.owner_id === ownerId && candidate.path === path)
      return row ? ({ ...row } as T) : null
    }
    return null
  }

  run(query: string, values: D1Value[]): void {
    if (query.startsWith('DELETE FROM notes WHERE owner_id = ? AND vault_path = ?')) {
      this.rows.delete(rowKey(String(values[0]), String(values[1]), String(values[2])))
      return
    }
    if (query.startsWith('DELETE FROM notes WHERE owner_id = ? AND path = ?')) {
      const ownerId = String(values[0])
      const path = String(values[1])
      for (const [key, row] of this.rows) {
        if (row.owner_id === ownerId && row.path === path) this.rows.delete(key)
      }
      return
    }
    if (query.startsWith('INSERT INTO notes')) {
      const row = {
        owner_id: String(values[0]),
        vault_path: String(values[1]),
        path: String(values[2]),
        content: String(values[3]),
        created_at: Number(values[4]),
        modified_at: Number(values[5]),
      }
      this.rows.set(rowKey(row.owner_id, row.vault_path, row.path), row)
    }
  }
}

describe('Cloudflare vault API route', () => {
  it('persists saved notes and returns them through the existing content contract', async () => {
    const db = new MemoryD1()
    const env = { TOLARIA_DB: db }
    const saveResponse = await handleVaultRequest(jsonRequest('/api/vault/save', {
      content: '# Saved in D1\n',
      path: '/cloudflare/tolaria/saved-in-d1.md',
      vaultPath: '/cloudflare/tolaria',
    }), env)
    expect(saveResponse.ok).toBe(true)

    const contentResponse = await handleVaultRequest(jsonRequest('/api/vault/content', {
      path: '/cloudflare/tolaria/saved-in-d1.md',
    }), env)
    await expect(contentResponse.json()).resolves.toEqual({ content: '# Saved in D1\n' })
  })

  it('seeds the default vault on first list request', async () => {
    const response = await handleVaultRequest(jsonRequest('/api/vault/list', {
      path: '/cloudflare/tolaria',
    }), { TOLARIA_DB: new MemoryD1() })
    const entries = await response.json() as Array<{ title: string }>

    expect(entries.map((entry) => entry.title)).toContain('Welcome to Tolaria Web')
  })

  it('requires a Cloudflare Access token when Access env vars are configured', async () => {
    const response = await handleVaultRequest(jsonRequest('/api/vault/list', {
      path: '/cloudflare/tolaria',
    }), {
      CLOUDFLARE_ACCESS_AUD: 'application-audience-tag',
      CLOUDFLARE_ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com',
      TOLARIA_DB: new MemoryD1(),
    })

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({ error: 'Missing Cloudflare Access JWT' })
  })
})

function rowKey(ownerId: string, vaultPath: string, path: string): string {
  return `${ownerId}:${vaultPath}:${path}`
}

function jsonRequest(path: string, body: Record<string, unknown>): Request {
  return new Request(`https://example.com${path}`, {
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
}
