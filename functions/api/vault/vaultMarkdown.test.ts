import { describe, expect, it } from 'vitest'
import { parseStoredNote, wikilinkTargets } from './vaultMarkdown'

describe('Cloudflare vault markdown parsing', () => {
  it('maps Markdown frontmatter into the browser vault entry shape', () => {
    const entry = parseStoredNote({
      content: `---
title: Fallback Title
type: Project
status: Active
owner: Luca
priority: 3
belongs_to:
  - "[[workspace]]"
related_to: ["[[cloudflare-workers]]"]
---

# Cloudflare Tolaria

This note links to [[worker-notes|Worker Notes]].
`,
      created_at: 10,
      modified_at: 20,
      owner_id: 'local-dev',
      path: '/cloudflare/tolaria/cloudflare-tolaria.md',
      vault_path: '/cloudflare/tolaria',
    })

    expect(entry.title).toBe('Cloudflare Tolaria')
    expect(entry.isA).toBe('Project')
    expect(entry.status).toBe('Active')
    expect(entry.belongsTo).toEqual(['[[workspace]]'])
    expect(entry.relatedTo).toEqual(['[[cloudflare-workers]]'])
    expect(entry.outgoingLinks).toEqual(['worker-notes'])
    expect(entry.properties).toEqual({ Owner: 'Luca', Priority: 3 })
    expect(entry.fileKind).toBe('markdown')
  })

  it('deduplicates wikilink targets and removes aliases', () => {
    expect(wikilinkTargets('See [[one|One]], [[two]], and [[one]].')).toEqual(['one', 'two'])
  })
})
