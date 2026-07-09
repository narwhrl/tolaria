---
title: "Cloudflare Pages and Workers webapp target"
status: accepted
date: 2026-07-09
---

# ADR-0157: Cloudflare Pages and Workers webapp target

## Context

Tolaria's desktop architecture treats the local filesystem as the source of truth and reaches it through Tauri/Rust commands. A Cloudflare-hosted webapp cannot use local filesystem APIs, a native file watcher, local Git, Tauri windows, or CLI agent subprocesses. The browser renderer already has a non-Tauri path: `mockInvoke()` can translate selected vault commands into `/api/vault/*` HTTP requests before falling back to demo mocks.

## Decision

Add a Cloudflare Pages target that reuses the existing Vite/React browser renderer and implements the `/api/vault/*` protocol as a Pages Function backed by Cloudflare D1.

The first Cloudflare backend stores Markdown note content in a `notes` table:

- `owner_id`
- `vault_path`
- `path`
- `content`
- `created_at`
- `modified_at`

The Worker validates Cloudflare Access JWTs when Access environment variables are configured. It accepts the Access assertion header or authorization cookie, verifies issuer, audience, expiry, not-before, and RS256 signature against the team JWKS endpoint, then scopes D1 rows by the token subject. When Access is not configured, local preview uses a `local-dev` owner.

The Worker parses Markdown/frontmatter into the same browser-facing `VaultEntry` shape used by the mock Tauri layer. It supports listing, reading, searching, saving, deleting, and basic rename operations. Empty D1 vaults are seeded with starter Markdown notes per owner so a deployed webapp can boot into a useful state without local files.

Desktop-only behavior remains explicitly degraded in the web target. Local Git, native watchers, OS windows, filesystem pickers, Tauri asset URLs, MCP registration, and CLI agent processes are not reimplemented by this ADR.

## Consequences

- The web build can run entirely on Cloudflare Pages/Workers plus D1 for persisted Markdown state.
- The renderer keeps its existing Tauri/browser runtime split instead of introducing a second app shell.
- D1 is a pragmatic first storage backend because immediate read-after-write behavior matters for editing. R2 can be added later for binary attachments.
- Cloudflare Access is the first authorization boundary for hosted personal vault data; Tolaria still has no independent in-app account system.
- The Cloudflare target is not yet equivalent to the desktop app. Features that rely on local OS capabilities need product decisions before being rebuilt for the web.
