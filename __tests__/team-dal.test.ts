// Equipo y ajustes en la DAL (F11): quién puede qué y que nadie cambie su propio rol.
import { beforeEach, describe, expect, test, vi } from 'vitest'

const USER = '0b4f2c1e-8a8e-4f7b-9a51-2f0f6d1c3a77'
const OTHER = '5d1c6a8e-2b9f-4c1d-8e3a-7f6b5a4c3d21'
const mocks = vi.hoisted(() => ({
  viewer: null as unknown,
  listTeam: vi.fn(),
  changeRole: vi.fn(),
  getGymSettings: vi.fn(),
  saveBookingRules: vi.fn(),
  saveGymIdentity: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`)
  }),
}))
vi.mock('@/lib/auth', () => ({
  getAuth: () => ({ getSession: async () => ({ data: { user: { id: USER, name: 'Ana', email: 'ana@example.test' } } }) }),
}))
vi.mock('@/lib/data/profiles', () => ({ ensureProfile: async () => mocks.viewer, createSignUpProfile: vi.fn(), getMyProfile: vi.fn(), updateMyProfile: vi.fn(), setMyAvatar: vi.fn() }))
vi.mock('@/lib/data/team', () => ({ listTeam: mocks.listTeam, changeRole: mocks.changeRole }))
vi.mock('@/lib/data/settings', () => ({
  getGymSettings: mocks.getGymSettings,
  saveBookingRules: mocks.saveBookingRules,
  saveGymIdentity: mocks.saveGymIdentity,
}))
vi.mock('@/lib/push', () => ({ pushPublicKey: () => 'clave-publica', webPushSender: 'sender' }))
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }))
vi.mock('@/db', () => ({ getDb: () => 'http-db', getTxDb: () => 'tx-db' }))
vi.mock('next/headers', () => ({ cookies: vi.fn(async () => ({})), headers: vi.fn(async () => new Headers()) }))
vi.mock('next/navigation', () => ({ redirect: mocks.redirect, unstable_rethrow: vi.fn() }))
vi.mock('next/server', () => ({ after: (callback: () => unknown) => callback() }))

import { changeTeamRole, getGymSettings, listTeam, saveBookingRules, saveGymIdentity } from '@/lib/dal'

const profile = (role: string, extra: Record<string, unknown> = {}) => ({
  userId: USER,
  fullName: 'Ana Pérez',
  phone: '600000000',
  role,
  isCoach: false,
  status: 'active',
  ...extra,
})
const rules = { bookingWindowDays: '10', cancelDeadlineMinutes: '60', reminderMinutes: '30' }
const identity = { name: 'Athlos', timezone: 'Europe/Madrid' }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.viewer = profile('developer')
})

describe('equipo: solo el desarrollador', () => {
  test.each(['admin', 'coach', 'client'])('un %s no lista ni cambia roles', async (role) => {
    mocks.viewer = profile(role, { isCoach: role === 'coach' })
    await expect(listTeam()).rejects.toThrow('NEXT_REDIRECT')
    await expect(changeTeamRole({ userId: OTHER, role: 'admin' })).rejects.toThrow('NEXT_REDIRECT')
    expect(mocks.listTeam).not.toHaveBeenCalled()
    expect(mocks.changeRole).not.toHaveBeenCalled()
  })

  test('un administrador vuelve a su inicio', async () => {
    mocks.viewer = profile('admin')
    await expect(listTeam()).rejects.toThrow('NEXT_REDIRECT /admin')
  })

  test('el desarrollador lista con la búsqueda, solo si es texto', async () => {
    mocks.listTeam.mockResolvedValue([])
    await listTeam('luc')
    expect(mocks.listTeam).toHaveBeenLastCalledWith('http-db', 'luc')
    await listTeam({ x: 1 })
    expect(mocks.listTeam).toHaveBeenLastCalledWith('http-db', undefined)
  })

  test('cambia el rol de otra cuenta', async () => {
    mocks.changeRole.mockResolvedValue('done')
    expect(await changeTeamRole({ userId: OTHER, role: 'admin', isCoach: true })).toBe('done')
    expect(mocks.changeRole).toHaveBeenCalledWith('http-db', OTHER, 'admin', true)
  })

  test('nadie cambia el suyo, ni se admite developer o un id raro', async () => {
    expect(await changeTeamRole({ userId: USER, role: 'client' })).toBe('self')
    expect(await changeTeamRole({ userId: OTHER, role: 'developer' })).toBe('invalid')
    expect(await changeTeamRole({ userId: 'x', role: 'admin' })).toBe('invalid')
    expect(await changeTeamRole(null)).toBe('invalid')
    expect(mocks.changeRole).not.toHaveBeenCalled()
  })

  test('el resultado de «no encontrada» llega tal cual', async () => {
    mocks.changeRole.mockResolvedValue('not_found')
    expect(await changeTeamRole({ userId: OTHER, role: 'coach' })).toBe('not_found')
  })
})

describe('ajustes', () => {
  test('administración ve y guarda las reglas de reserva', async () => {
    mocks.viewer = profile('admin')
    mocks.getGymSettings.mockResolvedValue({ name: 'Athlos' })
    expect(await getGymSettings()).toEqual({ name: 'Athlos' })
    expect(await saveBookingRules(rules)).toEqual({ bookingWindowDays: 10, cancelDeadlineMinutes: 60, reminderMinutes: 30 })
    expect(mocks.saveBookingRules).toHaveBeenCalledOnce()
  })

  test('reglas no válidas: no se guarda nada', async () => {
    mocks.viewer = profile('admin')
    expect(await saveBookingRules({ ...rules, bookingWindowDays: '0' })).toBeNull()
    expect(mocks.saveBookingRules).not.toHaveBeenCalled()
  })

  test('un cliente o un entrenador sin rol de administración no entra en ajustes', async () => {
    for (const role of ['client', 'coach']) {
      mocks.viewer = profile(role, { isCoach: role === 'coach' })
      await expect(getGymSettings()).rejects.toThrow('NEXT_REDIRECT')
      await expect(saveBookingRules(rules)).rejects.toThrow('NEXT_REDIRECT')
    }
    expect(mocks.saveBookingRules).not.toHaveBeenCalled()
  })

  test('nombre y zona horaria: solo el desarrollador', async () => {
    mocks.viewer = profile('admin')
    await expect(saveGymIdentity(identity)).rejects.toThrow('NEXT_REDIRECT /admin')
    expect(mocks.saveGymIdentity).not.toHaveBeenCalled()
    mocks.viewer = profile('developer')
    expect(await saveGymIdentity(identity)).toEqual(identity)
    expect(await saveGymIdentity({ name: 'Athlos', timezone: 'Marte/Olimpo' })).toBeNull()
    expect(mocks.saveGymIdentity).toHaveBeenCalledOnce()
  })
})
