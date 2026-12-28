// «Hoy» del entrenador y de administración sigue la zona horaria de los ajustes (F11, AUDITORIA-2026-10-17 #1).
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  timeZone: 'Europe/Madrid',
  listCoachSessionsBetween: vi.fn(async () => []),
}))

vi.mock('@/lib/auth', () => ({ getAuth: () => ({ getSession: async () => ({ data: { user: { id: '5b0e3f0a-6f0c-4d8e-9c1a-0d7e2a4b9c11', name: 'X', email: 'x@example.test' } } }) }) }))
vi.mock('@/lib/data/profiles', () => ({
  ensureProfile: async () => ({ userId: 'coach-1', fullName: 'Laura Prueba', role: 'coach', isCoach: true, status: 'active', phone: '600000000' }),
  createSignUpProfile: vi.fn(),
  getMyProfile: vi.fn(),
  updateMyProfile: vi.fn(),
}))
vi.mock('@/lib/data/agenda', () => ({ listCoachSessionsBetween: mocks.listCoachSessionsBetween }))
vi.mock('@/lib/data/bookings', () => ({ getBookingSettings: async () => ({ timeZone: mocks.timeZone, bookingWindowDays: 7, cancelDeadlineMinutes: 120 }) }))
vi.mock('@/db', () => ({ getDb: () => 'http-db', getTxDb: () => 'tx-db' }))
vi.mock('next/headers', () => ({ cookies: vi.fn(async () => ({})), headers: vi.fn(async () => new Headers()) }))
vi.mock('next/navigation', () => ({ redirect: vi.fn(), unstable_rethrow: vi.fn() }))
vi.mock('next/server', () => ({ after: (callback: () => unknown) => callback() }))
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }))

import { getCoachDay, getCoachPeriod } from '@/lib/dal'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  // Madrid: 15 de octubre, 01:30. Nueva York: 14 de octubre, 19:30
  vi.setSystemTime(new Date('2026-10-14T23:30:00Z'))
})
afterEach(() => {
  vi.useRealTimers()
  mocks.timeZone = 'Europe/Madrid'
})

describe('«hoy» según la zona horaria del gimnasio', () => {
  test('en Madrid ya es 15 de octubre', async () => {
    expect((await getCoachDay('2026-10-15')).today).toBe('2026-10-15')
    expect((await getCoachPeriod({})).today).toBe('2026-10-15')
  })

  test('en Nueva York todavía es 14 de octubre', async () => {
    mocks.timeZone = 'America/New_York'
    expect((await getCoachDay('2026-10-14')).today).toBe('2026-10-14')
    expect((await getCoachPeriod({})).today).toBe('2026-10-14')
  })
})
