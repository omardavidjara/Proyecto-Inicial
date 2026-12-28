// Pantalla Equipo (F11): lista, cambio de rol y permisos de la acción.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const SELF = '0b4f2c1e-8a8e-4f7b-9a51-2f0f6d1c3a77'
const ANA = '5d1c6a8e-2b9f-4c1d-8e3a-7f6b5a4c3d21'
const DEV = '7e2d1f30-4c5b-4a69-8f10-1a2b3c4d5e6f'

const mocks = vi.hoisted(() => ({
  viewer: null as unknown,
  listTeam: vi.fn(),
  changeRole: vi.fn(),
  refresh: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`)
  }),
}))

vi.mock('@/lib/auth', () => ({ getAuth: () => ({ getSession: async () => ({ data: { user: { id: SELF, name: 'X', email: 'x@example.test' } } }) }) }))
vi.mock('@/lib/data/profiles', () => ({ ensureProfile: async () => mocks.viewer, createSignUpProfile: vi.fn(), getMyProfile: vi.fn(), updateMyProfile: vi.fn() }))
vi.mock('@/lib/data/team', () => ({ listTeam: mocks.listTeam, changeRole: mocks.changeRole, TEAM_PAGE_SIZE: 50 }))
vi.mock('@/db', () => ({ getDb: () => 'http-db', getTxDb: () => 'tx-db' }))
vi.mock('next/headers', () => ({ cookies: vi.fn(async () => ({})), headers: vi.fn(async () => new Headers()) }))
vi.mock('next/navigation', () => ({ redirect: mocks.redirect, unstable_rethrow: vi.fn(), usePathname: () => '/admin/equipo' }))
vi.mock('next/cache', () => ({ refresh: mocks.refresh }))
vi.mock('sonner', () => ({ toast: { success: mocks.toastSuccess, error: mocks.toastError } }))

import { changeRoleAction } from '../app/admin/equipo/actions'
import EquipoPage from '../app/admin/equipo/page'

const as = (role: string) => {
  mocks.viewer = { userId: SELF, fullName: 'Yo Mismo', role, isCoach: false, status: 'active', phone: '600000000' }
}
const member = (userId: string, fullName: string, role: string, isCoach = false) => ({ userId, fullName, role, isCoach })

beforeEach(() => {
  vi.clearAllMocks()
  as('developer')
  mocks.listTeam.mockResolvedValue([member(SELF, 'Yo Mismo', 'developer'), member(ANA, 'Ana Pérez', 'coach', true), member(DEV, 'Otro Dev', 'developer')])
})
afterEach(cleanup)

const page = (q?: string) => EquipoPage({ searchParams: Promise.resolve(q ? { q } : {}) } as never)

describe('lista del equipo', () => {
  test('muestra roles y solo ofrece cambiar a quien se puede', async () => {
    render(await page())
    expect(screen.getByRole('heading', { level: 1, name: 'Equipo' })).toBeDefined()
    expect(screen.getByText('(tú)')).toBeDefined()
    expect(screen.getAllByText('Desarrollador')).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: /Cambiar el rol de/ })).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Cambiar el rol de Ana Pérez' })).toBeDefined()
  })

  test('la búsqueda llega a la capa de datos y sin resultados se explica', async () => {
    mocks.listTeam.mockResolvedValue([])
    render(await page('zzz'))
    expect(mocks.listTeam).toHaveBeenCalledWith('http-db', 'zzz')
    expect(screen.getByText('Ninguna cuenta activa con ese nombre.')).toBeDefined()
  })

  test.each(['admin', 'coach', 'client'])('un %s no entra', async (role) => {
    as(role)
    await expect(page()).rejects.toThrow('NEXT_REDIRECT')
    expect(mocks.listTeam).not.toHaveBeenCalled()
  })
})

describe('cambiar el rol', () => {
  test('el diálogo guarda el rol elegido y avisa', async () => {
    mocks.changeRole.mockResolvedValue('done')
    render(await page())
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar el rol de Ana Pérez' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Rol'), { target: { value: 'admin' } })
    // Ana ya imparte clases: al subirla a administradora sigue marcada, y se puede quitar
    expect((within(dialog).getByLabelText('También imparte clases') as HTMLInputElement).checked).toBe(true)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }))
    await waitFor(() => expect(mocks.changeRole).toHaveBeenCalledWith('http-db', ANA, 'admin', true))
    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalledWith('Rol actualizado: Ana Pérez'))
    expect(mocks.refresh).toHaveBeenCalled()
  })

  test('si la cuenta ya no se puede cambiar, avisa y no recarga', async () => {
    mocks.changeRole.mockResolvedValue('not_found')
    render(await page())
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar el rol de Ana Pérez' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Guardar' }))
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalled())
    expect(mocks.refresh).not.toHaveBeenCalled()
  })
})

describe('acción del servidor', () => {
  test('rechaza el rol propio y los datos raros sin tocar la base de datos', async () => {
    expect(await changeRoleAction(SELF, 'client', false)).toEqual({ ok: false, message: 'No puedes cambiar tu propio rol.' })
    expect((await changeRoleAction(ANA, 'developer', false)).ok).toBe(false)
    expect((await changeRoleAction('x', 'admin', false)).ok).toBe(false)
    expect(mocks.changeRole).not.toHaveBeenCalled()
  })

  test('un administrador no puede usarla', async () => {
    as('admin')
    await expect(changeRoleAction(ANA, 'client', false)).rejects.toThrow('NEXT_REDIRECT')
    expect(mocks.changeRole).not.toHaveBeenCalled()
  })
})
