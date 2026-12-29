// Un teléfono, una cuenta: formato único, aviso previo e índice único como red de seguridad
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { createSignUpProfile, ensureProfile, isPhoneTaken, updateMyProfile, type Viewer } from '@/lib/data/profiles'
import { normalizePhone, phoneSchema } from '@/lib/validation/auth'

import { createTestDb, type TestDb } from './helpers/test-db'

let db: TestDb
let close: () => Promise<void>
let ana: Viewer
let bruno: Viewer

beforeAll(async () => {
  ;({ db, close } = await createTestDb())
  ana = await ensureProfile(db, { id: randomUUID(), name: 'Ana Prueba', email: 'ana@example.test' })
  bruno = await ensureProfile(db, { id: randomUUID(), name: 'Bruno Prueba', email: 'bruno@example.test' })
}, 60_000)

afterAll(async () => {
  await close()
})

describe('formato único del teléfono', () => {
  test.each([
    ['600 11 22 33', '+34600112233'],
    ['600112233', '+34600112233'],
    ['+34 600-11-22-33', '+34600112233'],
    ['0034 600 112 233', '+34600112233'],
    ['(+34) 700 11 22 33', '+34700112233'],
    ['+44 7700 900123', '+447700900123'],
    ['123456789', '123456789'],
  ])('%s → %s', (input, expected) => {
    expect(normalizePhone(input)).toBe(expected)
    expect(phoneSchema.safeParse(input).data ?? input).toBe(phoneSchema.safeParse(input).success ? expected : input)
  })

  test('sigue rechazando lo que no es un teléfono', () => {
    expect(phoneSchema.safeParse('12').success).toBe(false)
    expect(phoneSchema.safeParse('abc123456789').success).toBe(false)
  })
})

describe('un teléfono solo puede tener una cuenta', () => {
  test('guardar uno libre funciona y lo guarda tal cual', async () => {
    expect(await updateMyProfile(db, ana, { fullName: 'Ana Prueba', phone: '+34611000001' })).toBe('saved')
    expect(await isPhoneTaken(db, '+34611000001')).toBe(true)
  })

  test('guardar el de otra cuenta se rechaza y no cambia nada', async () => {
    expect(await updateMyProfile(db, bruno, { fullName: 'Bruno Prueba', phone: '+34611000001' })).toBe('phone_taken')
    expect(await isPhoneTaken(db, '+34611000001', ana.userId)).toBe(false)
    expect(await isPhoneTaken(db, '+34611000001', bruno.userId)).toBe(true)
  })

  test('guardar el propio teléfono otra vez (cambiando solo el nombre) no es un conflicto', async () => {
    expect(await updateMyProfile(db, ana, { fullName: 'Ana P. López', phone: '+34611000001' })).toBe('saved')
  })

  test('el índice único protege aunque se salte la comprobación previa (dos registros a la vez)', async () => {
    await expect(
      createSignUpProfile(db, { userId: randomUUID(), fullName: 'Carla Prueba', phone: '+34611000001' }),
    ).rejects.toThrow()
  })

  test('una cuenta eliminada (teléfono a null) libera el número', async () => {
    const { profiles } = await import('@/db/schema')
    const { eq } = await import('drizzle-orm')
    await db.update(profiles).set({ phone: null }).where(eq(profiles.userId, ana.userId))
    expect(await isPhoneTaken(db, '+34611000001')).toBe(false)
    expect(await updateMyProfile(db, bruno, { fullName: 'Bruno Prueba', phone: '+34611000001' })).toBe('saved')
  })
})

describe('migración 0008 con datos anteriores', () => {
  test('unifica el formato y, si se repite, conserva el número la cuenta más antigua', async () => {
    const { profiles } = await import('@/db/schema')
    const { inArray, sql } = await import('drizzle-orm')
    await db.execute(sql`drop index "profiles_phone_uq"`)
    const [vieja, nueva] = [randomUUID(), randomUUID()]
    await db.insert(profiles).values([
      { userId: nueva, fullName: 'Nueva Prueba', phone: '0034622000002', createdAt: new Date('2026-02-01') },
      { userId: vieja, fullName: 'Vieja Prueba', phone: '622000002', createdAt: new Date('2026-01-01') },
    ])

    const migration = readFileSync('drizzle/0008_profiles_phone_unique.sql', 'utf8')
    for (const statement of migration.split('--> statement-breakpoint')) await db.execute(sql.raw(statement))

    const rows = await db.select().from(profiles).where(inArray(profiles.userId, [vieja, nueva]))
    expect(Object.fromEntries(rows.map((row) => [row.userId, row.phone]))).toEqual({ [vieja]: '+34622000002', [nueva]: null })
  })
})
