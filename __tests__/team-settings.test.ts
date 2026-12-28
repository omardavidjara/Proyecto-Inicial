// @vitest-environment node
// Equipo y ajustes (F11): validación, capa de datos sobre Postgres real (PGlite) y recordatorio según los ajustes.
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { gymSettings, profiles } from '@/db/schema'
import { dueReminders } from '@/lib/data/notices'
import { getGymSettings, getReminderMinutes, saveBookingRules, saveGymIdentity } from '@/lib/data/settings'
import { changeRole, listTeam } from '@/lib/data/team'
import { bookingRulesSchema, gymIdentitySchema } from '@/lib/validation/settings'
import { coachFlagFor, teamChangeSchema } from '@/lib/validation/team'

import { createTestDb, type TestDb } from './helpers/test-db'

let db: TestDb
let close: () => Promise<void>

beforeAll(async () => {
  ;({ db, close } = await createTestDb())
}, 60_000)

afterAll(async () => {
  await close()
})

beforeEach(async () => {
  await db.delete(profiles)
})

async function person(overrides: Partial<typeof profiles.$inferInsert> = {}) {
  const userId = randomUUID()
  await db.insert(profiles).values({ userId, fullName: 'Persona de prueba', status: 'active', ...overrides })
  return userId
}

const roleOf = async (userId: string) => (await db.select().from(profiles).where(eq(profiles.userId, userId)))[0]

describe('validación de ajustes', () => {
  test('reglas de reserva: números enteros dentro de rango', () => {
    expect(bookingRulesSchema.parse({ bookingWindowDays: ' 14 ', cancelDeadlineMinutes: '0', reminderMinutes: '90' })).toEqual({
      bookingWindowDays: 14,
      cancelDeadlineMinutes: 0,
      reminderMinutes: 90,
    })
    for (const bad of [{ bookingWindowDays: '0' }, { bookingWindowDays: '61' }, { cancelDeadlineMinutes: '-1' }, { reminderMinutes: '1.5' }, { reminderMinutes: '' }, { reminderMinutes: '1441' }]) {
      expect(bookingRulesSchema.safeParse({ bookingWindowDays: '7', cancelDeadlineMinutes: '120', reminderMinutes: '120', ...bad }).success).toBe(false)
    }
  })

  test('nombre y zona horaria: la zona tiene que existir', () => {
    expect(gymIdentitySchema.parse({ name: '  Athlos ', timezone: 'Atlantic/Canary' })).toEqual({ name: 'Athlos', timezone: 'Atlantic/Canary' })
    expect(gymIdentitySchema.safeParse({ name: '', timezone: 'Europe/Madrid' }).success).toBe(false)
    expect(gymIdentitySchema.safeParse({ name: 'x'.repeat(81), timezone: 'Europe/Madrid' }).success).toBe(false)
    expect(gymIdentitySchema.safeParse({ name: 'Athlos', timezone: 'Marte/Olimpo' }).success).toBe(false)
  })
})

describe('validación del cambio de rol', () => {
  test('no admite developer ni ids que no son uuid', () => {
    const userId = randomUUID()
    expect(teamChangeSchema.safeParse({ userId, role: 'developer' }).success).toBe(false)
    expect(teamChangeSchema.safeParse({ userId: 'x', role: 'admin' }).success).toBe(false)
    expect(teamChangeSchema.parse({ userId, role: 'admin' }).isCoach).toBe(false)
  })

  test('la marca de entrenador sigue al rol', () => {
    expect(coachFlagFor('coach', false)).toBe(true)
    expect(coachFlagFor('client', true)).toBe(false)
    expect(coachFlagFor('admin', true)).toBe(true)
    expect(coachFlagFor('admin', false)).toBe(false)
  })
})

describe('equipo (capa de datos)', () => {
  test('sin búsqueda lista solo al personal activo, desarrolladores primero', async () => {
    await person({ fullName: 'Cliente', role: 'client' })
    await person({ fullName: 'Pendiente', role: 'admin', status: 'pending' })
    await person({ fullName: 'Baja', role: 'coach', isCoach: true, status: 'inactive' })
    await person({ fullName: 'Eliminada', role: 'coach', isCoach: true, deletedAt: new Date() })
    await person({ fullName: 'Zoe', role: 'coach', isCoach: true })
    await person({ fullName: 'Ana', role: 'admin' })
    await person({ fullName: 'Dev', role: 'developer' })
    expect((await listTeam(db)).map((m) => m.fullName)).toEqual(['Dev', 'Ana', 'Zoe'])
  })

  test('con búsqueda encuentra también a clientes activos y trata % y _ como texto', async () => {
    await person({ fullName: 'Lucía Pérez', role: 'client' })
    await person({ fullName: 'Lucas', role: 'client' })
    expect((await listTeam(db, 'luc')).map((m) => m.fullName).sort()).toEqual(['Lucas', 'Lucía Pérez'])
    expect(await listTeam(db, '%')).toEqual([])
    expect(await listTeam(db, '_')).toEqual([])
  })

  test('cambia el rol y ajusta la marca de entrenador', async () => {
    const id = await person({ role: 'client' })
    expect(await changeRole(db, id, 'coach', false)).toBe('done')
    expect(await roleOf(id)).toMatchObject({ role: 'coach', isCoach: true })
    expect(await changeRole(db, id, 'admin', true)).toBe('done')
    expect(await roleOf(id)).toMatchObject({ role: 'admin', isCoach: true })
    expect(await changeRole(db, id, 'admin', false)).toBe('done')
    expect(await roleOf(id)).toMatchObject({ role: 'admin', isCoach: false })
    expect(await changeRole(db, id, 'client', true)).toBe('done')
    expect(await roleOf(id)).toMatchObject({ role: 'client', isCoach: false })
  })

  test('no toca a un developer, a cuentas no activas, eliminadas ni inexistentes', async () => {
    const dev = await person({ role: 'developer' })
    const pending = await person({ role: 'client', status: 'pending' })
    const inactive = await person({ role: 'client', status: 'inactive' })
    const deleted = await person({ role: 'client', deletedAt: new Date() })
    for (const id of [dev, pending, inactive, deleted, randomUUID()]) {
      expect(await changeRole(db, id, 'admin', false)).toBe('not_found')
    }
    expect((await roleOf(dev)).role).toBe('developer')
    expect((await roleOf(pending)).role).toBe('client')
    expect((await roleOf(inactive)).role).toBe('client')
    expect((await roleOf(deleted)).role).toBe('client')
  })
})

describe('ajustes del gimnasio (capa de datos)', () => {
  test('guarda las reglas sin tocar nombre ni zona, y al revés', async () => {
    const before = await getGymSettings(db)
    await saveBookingRules(db, { bookingWindowDays: 14, cancelDeadlineMinutes: 60, reminderMinutes: 30 })
    expect(await getGymSettings(db)).toEqual({ ...before, bookingWindowDays: 14, cancelDeadlineMinutes: 60, reminderMinutes: 30 })
    await saveGymIdentity(db, { name: 'Athlos Canarias', timezone: 'Atlantic/Canary' })
    expect(await getGymSettings(db)).toEqual({
      name: 'Athlos Canarias',
      timezone: 'Atlantic/Canary',
      bookingWindowDays: 14,
      cancelDeadlineMinutes: 60,
      reminderMinutes: 30,
    })
    await db.update(gymSettings).set({ name: before.name, timezone: before.timezone, bookingWindowDays: 7, cancelDeadlineMinutes: 120, reminderMinutes: 120 }).where(eq(gymSettings.id, 1))
  })

  test('si falta la fila, devuelve los valores de SPEC y la crea al guardar', async () => {
    const [row] = await db.select().from(gymSettings)
    await db.delete(gymSettings)
    expect(await getGymSettings(db)).toMatchObject({ bookingWindowDays: 7, cancelDeadlineMinutes: 120, reminderMinutes: 120, timezone: 'Europe/Madrid' })
    expect(await getReminderMinutes(db)).toBe(120)
    await saveBookingRules(db, { bookingWindowDays: 3, cancelDeadlineMinutes: 0, reminderMinutes: 0 })
    expect(await getGymSettings(db)).toMatchObject({ bookingWindowDays: 3, cancelDeadlineMinutes: 0, reminderMinutes: 0 })
    await db.delete(gymSettings)
    await db.insert(gymSettings).values(row)
  })

  test('el recordatorio con 0 minutos no avisa a nadie', async () => {
    await db.update(gymSettings).set({ reminderMinutes: 0 }).where(eq(gymSettings.id, 1))
    expect(await dueReminders(db, new Date())).toEqual([])
    await db.update(gymSettings).set({ reminderMinutes: 120 }).where(eq(gymSettings.id, 1))
  })
})
