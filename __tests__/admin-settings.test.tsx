// Pantalla Ajustes (F11): reglas de reserva para administración; nombre y zona horaria solo para el desarrollador.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const SELF = '0b4f2c1e-8a8e-4f7b-9a51-2f0f6d1c3a77'
const settings = { name: 'Athlos Centro Deportivo', timezone: 'Europe/Madrid', bookingWindowDays: 7, cancelDeadlineMinutes: 120, reminderMinutes: 120 }

const mocks = vi.hoisted(() => ({
  viewer: null as unknown,
  getGymSettings: vi.fn(),
  saveBookingRules: vi.fn(),
  saveGymIdentity: vi.fn(),
  refresh: vi.fn(),
  toastSuccess: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`)
  }),
}))

vi.mock('@/lib/auth', () => ({ getAuth: () => ({ getSession: async () => ({ data: { user: { id: SELF, name: 'X', email: 'x@example.test' } } }) }) }))
vi.mock('@/lib/data/profiles', () => ({ ensureProfile: async () => mocks.viewer, createSignUpProfile: vi.fn(), getMyProfile: vi.fn(), updateMyProfile: vi.fn() }))
vi.mock('@/lib/data/settings', () => ({ getGymSettings: mocks.getGymSettings, saveBookingRules: mocks.saveBookingRules, saveGymIdentity: mocks.saveGymIdentity }))
vi.mock('@/db', () => ({ getDb: () => 'http-db', getTxDb: () => 'tx-db' }))
vi.mock('next/headers', () => ({ cookies: vi.fn(async () => ({})), headers: vi.fn(async () => new Headers()) }))
vi.mock('next/navigation', () => ({ redirect: mocks.redirect, unstable_rethrow: vi.fn(), usePathname: () => '/admin/ajustes' }))
vi.mock('next/cache', () => ({ refresh: mocks.refresh }))
vi.mock('sonner', () => ({ toast: { success: mocks.toastSuccess, error: vi.fn() } }))

import { saveBookingRulesAction, saveGymIdentityAction } from '../app/admin/ajustes/actions'
import AjustesPage from '../app/admin/ajustes/page'

const as = (role: string) => {
  mocks.viewer = { userId: SELF, fullName: 'Yo Mismo', role, isCoach: false, status: 'active', phone: '600000000' }
}
const form = (fields: Record<string, string>) => {
  const data = new FormData()
  for (const [key, value] of Object.entries(fields)) data.set(key, value)
  return data
}
const rules = { bookingWindowDays: '10', cancelDeadlineMinutes: '60', reminderMinutes: '30' }

beforeEach(() => {
  vi.clearAllMocks()
  as('admin')
  mocks.getGymSettings.mockResolvedValue(settings)
})
afterEach(cleanup)

describe('página', () => {
  test('el administrador edita las reglas y solo ve el nombre y la zona', async () => {
    render(await AjustesPage())
    expect((screen.getByLabelText('Días de antelación para reservar') as HTMLInputElement).value).toBe('7')
    expect((screen.getByLabelText(/Plazo para anular/) as HTMLInputElement).value).toBe('120')
    expect(screen.getByText('Athlos Centro Deportivo')).toBeDefined()
    expect(screen.queryByLabelText('Zona horaria')).toBeNull()
    expect(screen.getByText(/Solo el desarrollador puede cambiar/)).toBeDefined()
  })

  test('el desarrollador también edita nombre y zona horaria', async () => {
    as('developer')
    render(await AjustesPage())
    expect((screen.getByLabelText('Nombre del gimnasio') as HTMLInputElement).value).toBe('Athlos Centro Deportivo')
    expect((screen.getByLabelText('Zona horaria') as HTMLInputElement).value).toBe('Europe/Madrid')
  })

  test.each(['coach', 'client'])('un %s no entra', async (role) => {
    as(role)
    await expect(AjustesPage()).rejects.toThrow('NEXT_REDIRECT')
    expect(mocks.getGymSettings).not.toHaveBeenCalled()
  })

  test('guardar las reglas manda los números y avisa', async () => {
    render(await AjustesPage())
    fireEvent.change(screen.getByLabelText('Días de antelación para reservar'), { target: { value: '14' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Guardar' })[0])
    await waitFor(() => expect(mocks.saveBookingRules).toHaveBeenCalledWith('http-db', { bookingWindowDays: 14, cancelDeadlineMinutes: 120, reminderMinutes: 120 }))
    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalledWith('Reglas guardadas'))
  })

  test('una zona horaria inventada se rechaza en el formulario', async () => {
    as('developer')
    render(await AjustesPage())
    fireEvent.change(screen.getByLabelText('Zona horaria'), { target: { value: 'Marte/Olimpo' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Guardar' })[1])
    expect(await screen.findByText(/Zona horaria no válida/)).toBeDefined()
    expect(mocks.saveGymIdentity).not.toHaveBeenCalled()
  })
})

describe('acciones del servidor', () => {
  const none = {}

  test('las reglas válidas se guardan; las no válidas devuelven el error de cada campo', async () => {
    expect(await saveBookingRulesAction(none, form(rules))).toEqual({ saved: true })
    expect(mocks.refresh).toHaveBeenCalledOnce()
    const bad = await saveBookingRulesAction(none, form({ ...rules, bookingWindowDays: '0', reminderMinutes: 'abc' }))
    expect(bad.saved).toBeUndefined()
    expect(bad.fieldErrors?.bookingWindowDays).toBeTruthy()
    expect(bad.fieldErrors?.reminderMinutes).toBeTruthy()
    expect(mocks.saveBookingRules).toHaveBeenCalledOnce()
  })

  test('un cliente no guarda reglas', async () => {
    as('client')
    await expect(saveBookingRulesAction(none, form(rules))).rejects.toThrow('NEXT_REDIRECT')
    expect(mocks.saveBookingRules).not.toHaveBeenCalled()
  })

  test('nombre y zona: solo el desarrollador', async () => {
    const data = { name: 'Athlos', timezone: 'Atlantic/Canary' }
    await expect(saveGymIdentityAction(none, form(data))).rejects.toThrow('NEXT_REDIRECT /admin')
    expect(mocks.saveGymIdentity).not.toHaveBeenCalled()
    as('developer')
    expect(await saveGymIdentityAction(none, form(data))).toEqual({ saved: true })
    expect(mocks.saveGymIdentity).toHaveBeenCalledWith('http-db', data)
  })
})
