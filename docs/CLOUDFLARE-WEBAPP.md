# Cloudflare Webapp

Tolaria has an experimental Cloudflare Pages target on the `cloudflare-webapp` branch.

## Architecture

- Static app: Vite builds the existing React browser renderer to `dist/`.
- API: Pages Functions route `/api/vault/*` to `functions/api/vault/[[path]].ts`.
- Authentication: Cloudflare Access JWTs are validated in the Pages Function before vault requests reach D1.
- Storage: Cloudflare D1 persists Markdown notes in the `notes` table, scoped by the Access user subject.
- Runtime bridge: non-Tauri renderer calls continue through `src/mock-tauri`, which already maps supported vault commands to `/api/vault/*`.

The first Cloudflare backend supports note list, read, search, save, delete, title rename, filename rename, and whole-vault content reads. Desktop-only features such as local Git, filesystem watching, native windows, OS file dialogs, MCP registration, and CLI agents intentionally fall back to the existing browser mocks or no-op states.

## First Setup

Create a real D1 database and replace the placeholder `database_id` in `wrangler.toml`:

```bash
pnpm dlx wrangler@4.107.1 d1 create tolaria-web
```

Apply the schema:

```bash
pnpm dlx wrangler@4.107.1 d1 migrations apply tolaria-web
```

Configure Cloudflare Access for the Pages application, then set these environment variables in Cloudflare:

```bash
CLOUDFLARE_ACCESS_TEAM_DOMAIN="https://<team>.cloudflareaccess.com"
CLOUDFLARE_ACCESS_AUD="<Access application AUD tag>"
```

The Worker accepts the `Cf-Access-Jwt-Assertion` header that Cloudflare Access injects after a successful login. It also accepts the `CF_Authorization` cookie for browser requests. The JWT is verified with the team's JWKS endpoint at `<team-domain>/cdn-cgi/access/certs`, and its `iss`, `aud`, `exp`, `nbf`, and RS256 signature must match before the request can access D1.

## Local Preview

```bash
pnpm cloudflare:preview
```

The Worker seeds an empty D1 vault with starter notes on the first `/api/vault/list` request. If the Access environment variables are not set, local preview uses a `local-dev` owner so the app can run without a Cloudflare login.

## Deploy

```bash
pnpm cloudflare:deploy
```

Cloudflare Pages uses `pages_build_output_dir = "dist"` from `wrangler.toml`.

## Current Limits

- Authentication depends on Cloudflare Access; there is no in-app account system yet.
- No R2-backed binary attachments yet.
- No Git-backed history/sync in the web target.
- No native filesystem watcher or local-vault picker.
- No CLI agent subprocesses from the Worker runtime.
