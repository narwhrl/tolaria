import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  authenticateAccessRequest,
  clearAccessJwksCacheForTests,
} from './accessAuth'

const textEncoder = new TextEncoder()

describe('Cloudflare Access authentication', () => {
  afterEach(() => {
    clearAccessJwksCacheForTests()
    vi.unstubAllGlobals()
  })

  it('uses a local development owner when Access is not configured', async () => {
    const identity = await authenticateAccessRequest(new Request('https://example.com/api/vault/ping'), {})

    expect(identity).toEqual({
      authRequired: false,
      email: null,
      name: 'Local Development',
      ownerId: 'local-dev',
      subject: 'local-dev',
    })
  })

  it('rejects configured Access requests without a JWT', async () => {
    await expect(authenticateAccessRequest(new Request('https://example.com/api/vault/list'), {
      CLOUDFLARE_ACCESS_AUD: 'application-audience-tag',
      CLOUDFLARE_ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com',
    })).rejects.toMatchObject({
      message: 'Missing Cloudflare Access JWT',
      status: 401,
    })
  })

  it('treats malformed JWT signatures as authentication failures', async () => {
    const issuer = 'https://team.cloudflareaccess.com'
    const token = [
      base64UrlEncode(JSON.stringify({ alg: 'RS256', kid: 'access-key-1' })),
      base64UrlEncode(JSON.stringify({
        aud: 'application-audience-tag',
        exp: Math.floor(Date.now() / 1000) + 300,
        iss: issuer,
        sub: 'access-user-123',
      })),
      '%',
    ].join('.')

    await expect(authenticateAccessRequest(new Request('https://example.com/api/vault/list', {
      headers: { 'Cf-Access-Jwt-Assertion': token },
    }), {
      CLOUDFLARE_ACCESS_AUD: 'application-audience-tag',
      CLOUDFLARE_ACCESS_TEAM_DOMAIN: issuer,
    })).rejects.toMatchObject({
      message: 'Invalid Cloudflare Access JWT signature',
      status: 401,
    })
  })

  it('verifies a Cloudflare Access JWT with the issuer JWKS', async () => {
    const issuer = 'https://team.cloudflareaccess.com'
    const audience = 'application-audience-tag'
    const keyPair = await createRsaKeyPair()
    const publicJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey)
    const now = Math.floor(Date.now() / 1000)
    const token = await signedJwt({
      kid: 'access-key-1',
      payload: {
        aud: [audience],
        email: 'person@example.com',
        exp: now + 300,
        iss: issuer,
        name: 'Person Example',
        nbf: now - 30,
        sub: 'access-user-123',
      },
      privateKey: keyPair.privateKey,
    })
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe(`${issuer}/cdn-cgi/access/certs`)
      return new Response(JSON.stringify({
        keys: [{ ...publicJwk, alg: 'RS256', kid: 'access-key-1', use: 'sig' }],
      }))
    })
    vi.stubGlobal('fetch', fetchMock)

    const identity = await authenticateAccessRequest(new Request('https://example.com/api/vault/list', {
      headers: { 'Cf-Access-Jwt-Assertion': token },
    }), {
      CLOUDFLARE_ACCESS_AUD: audience,
      CLOUDFLARE_ACCESS_TEAM_DOMAIN: issuer,
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(identity).toEqual({
      authRequired: true,
      email: 'person@example.com',
      name: 'Person Example',
      ownerId: 'access:access-user-123',
      subject: 'access-user-123',
    })
  })
})

async function createRsaKeyPair(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey(
    {
      hash: 'SHA-256',
      modulusLength: 2048,
      name: 'RSASSA-PKCS1-v1_5',
      publicExponent: new Uint8Array([1, 0, 1]),
    },
    true,
    ['sign', 'verify'],
  )
}

interface SignedJwtRequest {
  kid: string
  payload: Record<string, unknown>
  privateKey: CryptoKey
}

async function signedJwt(request: SignedJwtRequest): Promise<string> {
  const header = base64UrlEncode(JSON.stringify({
    alg: 'RS256',
    kid: request.kid,
    typ: 'JWT',
  }))
  const payload = base64UrlEncode(JSON.stringify(request.payload))
  const signedData = `${header}.${payload}`
  const signature = await crypto.subtle.sign(
    { name: 'RSASSA-PKCS1-v1_5' },
    request.privateKey,
    textEncoder.encode(signedData),
  )
  return `${signedData}.${base64UrlEncode(new Uint8Array(signature))}`
}

function base64UrlEncode(value: string | Uint8Array): string {
  const bytes = typeof value === 'string' ? textEncoder.encode(value) : value
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}
