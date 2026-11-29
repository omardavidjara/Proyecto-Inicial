// @vitest-environment node
// Avisos push ligados a reservas (F10 parte 3): plaza conseguida, sesión cancelada y recordatorio 2 h antes,
// sobre Postgres real (PGlite). Los textos no llevan datos de otras personas y el envío es único por reserva.
import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'

import { bookings, classTypes, memberships, notifications, plans, profiles, pushDevices, sessions } from '@/db/schema'
import { bookSession, cancelBooking, type Promotion } from '@/lib/data/bookings'
import { cancellationNotices, dueReminders, promotionNotices } from '@/lib/data/notices'
import { sendNotices, type PushSender } from '@/lib/data/push'
import { cancelSession } from '@/lib/data/schedule'

import { createTestDb, type TestDb } from './helpers/test-db'

let db: TestDb
let close: () => Promise<void>
let classTypeId: string
let planId: string

// Miércoles 14 de octubre de 2026, 10:00 en Madrid
const now = new Date('2026-10-14T08:00:00Z')
const HOUR = 3_600_000

beforeAll(async () => {
  ;({ db, close } = await createTestDb())
  const [type] = await db.insert(classTypes).values({ name: 'Funcional', durationMinutes: 60, defaultCapacity: 1, color: 'orange' }).returning()
  classTypeId = type.id
  const [plan] = await db.insert(plans).values({ name: 'Libre', period: 'unlimited', classesPerPeriod: null }).returning()
  planId = plan.id
}, 60_000)

afterAll(async () => {
  await close()
})

async function member(status: 'active' | 'inactive' = 'active') {
  const userId = randomUUID()
  await db.insert(profiles).values({ userId, fullName: `Cliente ${userId.slice(0, 4)}`, status })
  await db.insert(memberships).values({ userId, planId, startsOn: '2026-10-01' })
  await db.insert(pushDevices).values({ userId, platform: 'web', token: `https://push.example.test/${userId}`, p256dh: 'p', auth: 'a' })
  return userId
}

async function session(hours: number, capacity = 1) {
  const startsAt = new Date(now.getTime() + hours * HOUR)
  const [row] = await db
    .insert(sessions)
    .values({ classTypeId, startsAt, endsAt: new Date(startsAt.getTime() + HOUR), capacity })
    .returning()
  return row.id
}

const bookingId = async (userId: string, sessionId: string) =>
  (await db.select().from(bookings).where(and(eq(bookings.userId, userId), eq(bookings.sessionId, sessionId))))[0].id

const sender = () => vi.fn<PushSender>(async () => 'sent')

describe('plaza conseguida', () => {
  test('al anular una plaza, el primero de la lista de espera recibe el aviso y solo una vez', async () => {
    const s = await session(24)
    const ana = await member()
    const bruno = await member()
    expect(await bookSession(db, ana, s, now)).toBe('confirmed')
    expect(await bookSession(db, bruno, s, new Date(now.getTime() + 1000))).toBe('waitlisted')

    const promotions: Promotion[] = []
    expect(await cancelBooking(db, ana, await bookingId(ana, s), now, promotions)).toBe('cancelled')
    expect(promotions).toEqual([{ id: await bookingId(bruno, s), userId: bruno }])

    const notices = await promotionNotices(db, promotions)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({ userId: bruno, kind: 'waitlist_promoted', refId: await bookingId(bruno, s) })
    expect(notices[0].message.title).toBe('¡Tienes plaza!')
    expect(notices[0].message.body).toContain('Funcional')
    expect(notices[0].message.body).toContain('a las 10:00') // 08:00 UTC = 10:00 en Madrid

    const send = sender()
    expect(await sendNotices(db, send, notices)).toBe(1)
    expect(await sendNotices(db, send, notices)).toBe(0)
    expect(send).toHaveBeenCalledTimes(1)
  })

  test('sin promociones no hay avisos', async () => {
    expect(await promotionNotices(db, [])).toEqual([])
  })
})

describe('sesión cancelada', () => {
  test('avisa a confirmados y en espera, con el motivo, sin nombres de otros', async () => {
    const s = await session(48)
    const ana = await member()
    const bruno = await member()
    await bookSession(db, ana, s, now)
    await bookSession(db, bruno, s, new Date(now.getTime() + 1000))

    const affected: { id: string; userId: string }[] = []
    const result = await cancelSession(db, s, 'Entrenador enfermo', now, affected)
    expect(result).toEqual({ result: 'cancelled', cancelledBookings: 2 })

    const notices = await cancellationNotices(db, s, 'Entrenador enfermo', affected)
    expect(notices.map((n) => n.userId).sort()).toEqual([ana, bruno].sort())
    for (const notice of notices) {
      expect(notice.kind).toBe('session_cancelled')
      expect(notice.message.title).toBe('Clase cancelada')
      expect(notice.message.body).toContain('Motivo: Entrenador enfermo')
    }
    expect(await sendNotices(db, sender(), notices)).toBe(2)
  })

  test('sin motivo, el texto no lo menciona; sin reservas, no hay avisos', async () => {
    const s = await session(50)
    const ana = await member()
    await bookSession(db, ana, s, now)
    const affected: { id: string; userId: string }[] = []
    await cancelSession(db, s, null, now, affected)
    const [notice] = await cancellationNotices(db, s, null, affected)
    expect(notice.message.body).not.toContain('Motivo')
    expect(await cancellationNotices(db, s, null, [])).toEqual([])
  })
})

describe('recordatorio 2 h antes', () => {
  test('solo plazas confirmadas de sesiones que empiezan dentro de la ventana, y una sola vez', async () => {
    const soon = await session(1.5, 3)
    const far = await session(5, 3)
    const started = await session(-1, 3)
    const ana = await member()
    const bruno = await member()
    const full = await session(1, 1)
    const carla = await member()
    await bookSession(db, ana, soon, now)
    await bookSession(db, ana, far, now)
    await bookSession(db, bruno, full, now)
    await bookSession(db, carla, full, now) // en espera: no se recuerda
    await db.insert(bookings).values({ sessionId: started, userId: ana, createdBy: ana, status: 'confirmed' })

    const due = await dueReminders(db, now)
    const mine = due.filter((n) => new Set<string>([ana, bruno, carla]).has(n.userId))
    expect(mine.map((n) => `${n.userId}:${n.refId}`).sort()).toEqual(
      [`${ana}:${await bookingId(ana, soon)}`, `${bruno}:${await bookingId(bruno, full)}`].sort(),
    )
    expect(mine.every((n) => n.kind === 'reminder' && n.message.title === 'Tu clase empieza pronto')).toBe(true)

    const send = sender()
    expect(await sendNotices(db, send, due)).toBeGreaterThanOrEqual(2)
    expect(await sendNotices(db, send, await dueReminders(db, now))).toBe(0)
    const sentRows = await db.select().from(notifications).where(eq(notifications.kind, 'reminder'))
    expect(sentRows.filter((r) => r.userId === ana)).toHaveLength(1)
  })

  test('no se recuerda a cuentas dadas de baja ni sesiones canceladas', async () => {
    const s = await session(1, 3)
    const ana = await member()
    const baja = await member()
    await bookSession(db, ana, s, now)
    await bookSession(db, baja, s, now)
    await db.update(profiles).set({ status: 'inactive' }).where(eq(profiles.userId, baja))
    expect((await dueReminders(db, now)).map((n) => n.userId)).toContain(ana)
    expect((await dueReminders(db, now)).map((n) => n.userId)).not.toContain(baja)

    await db.update(sessions).set({ status: 'cancelled' }).where(eq(sessions.id, s))
    expect((await dueReminders(db, now)).map((n) => n.refId)).not.toContain(await bookingId(ana, s))
  })
})
