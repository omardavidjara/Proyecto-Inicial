import { expect, test } from 'vitest'
import nextConfig from '../next.config'

test('cabeceras de seguridad en toda la web, con la CSP base', async () => {
  const rules = (await nextConfig.headers?.()) ?? []
  const all = rules.find((rule) => rule.source === '/(.*)')
  const headers = Object.fromEntries((all?.headers ?? []).map((h) => [h.key, h.value]))

  expect(headers['X-Frame-Options']).toBe('DENY')
  expect(headers['X-Content-Type-Options']).toBe('nosniff')
  const csp = headers['Content-Security-Policy']
  for (const directive of ["frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'", "object-src 'none'"]) {
    expect(csp).toContain(directive)
  }
  // Scripts solo propios (con 'unsafe-inline' de Next, sin nonce) y destinos acotados
  expect(csp).toMatch(/script-src 'self' 'unsafe-inline'/)
  expect(csp).not.toMatch(/script-src[^;]*https?:/)
  expect(csp).toContain('connect-src')
  expect(csp).toContain('img-src')
  expect(headers['Permissions-Policy']).toBe('camera=(), microphone=(), geolocation=()')
})
