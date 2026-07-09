export interface AccessAuthEnv {
  CLOUDFLARE_ACCESS_AUD?: string
  CLOUDFLARE_ACCESS_REQUIRED?: string
  CLOUDFLARE_ACCESS_TEAM_DOMAIN?: string
  POLICY_AUD?: string
  TEAM_DOMAIN?: string
}

export interface AccessIdentity {
  authRequired: boolean
  email: string | null
  name: string | null
  ownerId: string
  subject: string
}

interface AccessConfig {
  audience: string
  issuer: string
}

interface DecodedAccessJwt {
  header: {
    kid: string
  }
  payload: Record<string, unknown>
  signature: Uint8Array<ArrayBuffer>
  signedData: Uint8Array<ArrayBuffer>
}

interface CachedJwks {
  expiresAt: number
  keys: AccessJwk[]
}

interface AccessJwk extends JsonWebKey {
  kid?: string
}

export class AccessAuthError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'AccessAuthError'
    this.status = status
  }
}

const ACCESS_JWKS_CACHE_MS = 10 * 60 * 1000
const CLOCK_SKEW_SECONDS = 60
const LOCAL_DEV_IDENTITY: AccessIdentity = {
  authRequired: false,
  email: null,
  name: 'Local Development',
  ownerId: 'local-dev',
  subject: 'local-dev',
}

const jwksCache = new Map<string, CachedJwks>()
const textDecoder = new TextDecoder()
const textEncoder = new TextEncoder()

export async function authenticateAccessRequest(request: Request, env: AccessAuthEnv): Promise<AccessIdentity> {
  const config = accessConfig(env)
  if (!config) return LOCAL_DEV_IDENTITY

  const token = accessTokenFromRequest(request)
  if (!token) throw new AccessAuthError('Missing Cloudflare Access JWT', 401)

  const decoded = decodeAccessJwt(token)
  validateAccessClaims(decoded.payload, config, currentUnixSeconds())
  await verifyAccessSignature(decoded, config.issuer)

  const subject = stringClaim(decoded.payload.sub)
    ?? stringClaim(decoded.payload.email)
    ?? stringClaim(decoded.payload.common_name)
  if (!subject) throw new AccessAuthError('Cloudflare Access JWT is missing a subject claim', 401)

  return {
    authRequired: true,
    email: stringClaim(decoded.payload.email),
    name: stringClaim(decoded.payload.name) ?? stringClaim(decoded.payload.common_name),
    ownerId: `access:${subject}`,
    subject,
  }
}

export function clearAccessJwksCacheForTests(): void {
  jwksCache.clear()
}

function accessConfig(env: AccessAuthEnv): AccessConfig | null {
  const teamDomain = optionalEnv(env.CLOUDFLARE_ACCESS_TEAM_DOMAIN) ?? optionalEnv(env.TEAM_DOMAIN)
  const audience = optionalEnv(env.CLOUDFLARE_ACCESS_AUD) ?? optionalEnv(env.POLICY_AUD)
  const explicitlyRequired = truthyEnv(env.CLOUDFLARE_ACCESS_REQUIRED)

  if (!teamDomain && !audience && !explicitlyRequired) return null
  if (!teamDomain) throw new AccessAuthError('Missing Cloudflare Access team domain', 500)
  if (!audience) throw new AccessAuthError('Missing Cloudflare Access audience', 500)

  return {
    audience,
    issuer: normalizeIssuer(teamDomain),
  }
}

function optionalEnv(value: string | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

function truthyEnv(value: string | undefined): boolean {
  return value === '1' || value?.toLowerCase() === 'true'
}

function normalizeIssuer(teamDomain: string): string {
  const trimmed = teamDomain.trim().replace(/\/+$/, '')
  if (!trimmed) throw new AccessAuthError('Missing Cloudflare Access team domain', 500)
  const issuer = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  if (!issuer.startsWith('https://')) {
    throw new AccessAuthError('Cloudflare Access team domain must use HTTPS', 500)
  }
  return issuer
}

function accessTokenFromRequest(request: Request): string | null {
  const assertion = request.headers.get('Cf-Access-Jwt-Assertion')?.trim()
  if (assertion) return assertion

  return cookieValue(request.headers.get('Cookie'), 'CF_Authorization')
}

function cookieValue(header: string | null, name: string): string | null {
  if (!header) return null
  for (const pair of header.split(';')) {
    const separator = pair.indexOf('=')
    if (separator === -1) continue
    const key = pair.slice(0, separator).trim()
    if (key !== name) continue
    const value = pair.slice(separator + 1).trim()
    return value || null
  }
  return null
}

function decodeAccessJwt(token: string): DecodedAccessJwt {
  const parts = token.split('.')
  if (parts.length !== 3) throw new AccessAuthError('Invalid Cloudflare Access JWT', 401)

  const header = parseJwtJson(parts[0] ?? '', 'header')
  if (header.alg !== 'RS256') throw new AccessAuthError('Unsupported Cloudflare Access JWT algorithm', 401)

  const kid = stringClaim(header.kid)
  if (!kid) throw new AccessAuthError('Cloudflare Access JWT is missing a key id', 401)

  return {
    header: { kid },
    payload: parseJwtJson(parts[1] ?? '', 'payload'),
    signature: parseJwtSignature(parts[2] ?? ''),
    signedData: utf8Bytes(`${parts[0]}.${parts[1]}`),
  }
}

function parseJwtJson(value: string, label: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(textDecoder.decode(base64UrlToBytes(value))) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    throw new AccessAuthError(`Invalid Cloudflare Access JWT ${label}`, 401)
  }
  throw new AccessAuthError(`Invalid Cloudflare Access JWT ${label}`, 401)
}

function parseJwtSignature(value: string): Uint8Array<ArrayBuffer> {
  try {
    return base64UrlToBytes(value)
  } catch {
    throw new AccessAuthError('Invalid Cloudflare Access JWT signature', 401)
  }
}

function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/')
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

function utf8Bytes(value: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(textEncoder.encode(value))
}

function validateAccessClaims(payload: Record<string, unknown>, config: AccessConfig, now: number): void {
  if (stringClaim(payload.iss) !== config.issuer) {
    throw new AccessAuthError('Cloudflare Access JWT issuer does not match this Worker', 401)
  }
  if (!audienceIncludes(payload.aud, config.audience)) {
    throw new AccessAuthError('Cloudflare Access JWT audience does not match this application', 401)
  }

  const expiresAt = numberClaim(payload.exp)
  if (expiresAt === null || expiresAt <= now - CLOCK_SKEW_SECONDS) {
    throw new AccessAuthError('Cloudflare Access JWT has expired', 401)
  }

  const notBefore = numberClaim(payload.nbf)
  if (notBefore !== null && notBefore > now + CLOCK_SKEW_SECONDS) {
    throw new AccessAuthError('Cloudflare Access JWT is not active yet', 401)
  }
}

function audienceIncludes(value: unknown, expected: string): boolean {
  if (typeof value === 'string') return value === expected
  if (Array.isArray(value)) return value.some((item) => item === expected)
  return false
}

async function verifyAccessSignature(decoded: DecodedAccessJwt, issuer: string): Promise<void> {
  const jwk = await accessJwk(issuer, decoded.header.kid)
  const key = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { hash: 'SHA-256', name: 'RSASSA-PKCS1-v1_5' },
    false,
    ['verify'],
  )
  const valid = await crypto.subtle.verify(
    { name: 'RSASSA-PKCS1-v1_5' },
    key,
    decoded.signature,
    decoded.signedData,
  )
  if (!valid) throw new AccessAuthError('Cloudflare Access JWT signature is invalid', 401)
}

async function accessJwk(issuer: string, kid: string): Promise<AccessJwk> {
  const keys = await accessJwks(issuer, false)
  const key = keys.find((candidate) => candidate.kid === kid)
  if (key) return key

  jwksCache.delete(issuer)
  const refreshedKeys = await accessJwks(issuer, true)
  const refreshedKey = refreshedKeys.find((candidate) => candidate.kid === kid)
  if (!refreshedKey) throw new AccessAuthError('Cloudflare Access JWT key is unknown', 401)
  return refreshedKey
}

async function accessJwks(issuer: string, forceRefresh: boolean): Promise<AccessJwk[]> {
  const cached = jwksCache.get(issuer)
  const now = Date.now()
  if (!forceRefresh && cached && cached.expiresAt > now) return cached.keys

  const response = await fetch(`${issuer}/cdn-cgi/access/certs`)
  if (!response.ok) throw new AccessAuthError('Unable to load Cloudflare Access public keys', 500)

  const body = await response.json() as { keys?: unknown }
  if (!Array.isArray(body.keys)) throw new AccessAuthError('Invalid Cloudflare Access public key response', 500)

  const keys = body.keys.filter((key): key is AccessJwk => isJsonWebKey(key))
  jwksCache.set(issuer, { expiresAt: now + ACCESS_JWKS_CACHE_MS, keys })
  return keys
}

function isJsonWebKey(value: unknown): value is AccessJwk {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function stringClaim(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function numberClaim(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function currentUnixSeconds(): number {
  return Math.floor(Date.now() / 1000)
}
