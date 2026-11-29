import { and, eq, gt, inArray, lte } from "drizzle-orm"

import { bookings, classTypes, profiles, sessions } from "@/db/schema"
import {
  reminderMessage,
  sessionCancelledMessage,
  waitlistPromotedMessage,
  type SessionInfo,
} from "@/lib/notification-messages"

import { getBookingSettings, type Promotion } from "./bookings"
import type { Db } from "./db"
import type { Notice } from "./push"

// Avisos push ligados a reservas (SPEC F10 parte 3). Solo construyen los avisos; sendNotices (push.ts) los envía
// una sola vez por (usuario, tipo, reserva). La referencia de cada aviso es el id de la reserva.

/** Antelación del recordatorio: las sesiones que empiezan dentro de este margen y aún no han empezado */
export const REMINDER_WINDOW_MINUTES = 120

type Row = { bookingId: string; userId: string; className: string; startsAt: Date }

const toInfo = (row: Row, timeZone: string): SessionInfo => ({ className: row.className, startsAt: row.startsAt, timeZone })

/** Avisos de «tienes plaza» para las reservas que han salido de la lista de espera */
export async function promotionNotices(db: Db, promotions: Promotion[]): Promise<Notice[]> {
  if (promotions.length === 0) return []
  const rows = await db
    .select({ bookingId: bookings.id, userId: bookings.userId, className: classTypes.name, startsAt: sessions.startsAt })
    .from(bookings)
    .innerJoin(sessions, eq(sessions.id, bookings.sessionId))
    .innerJoin(classTypes, eq(classTypes.id, sessions.classTypeId))
    .where(inArray(bookings.id, promotions.map((p) => p.id)))
  const { timeZone } = await getBookingSettings(db)
  return rows.map((row) => ({
    userId: row.userId,
    kind: "waitlist_promoted" as const,
    refId: row.bookingId,
    message: waitlistPromotedMessage(toInfo(row, timeZone)),
  }))
}

/** Avisos de sesión cancelada para las reservas (confirmadas o en espera) que ha anulado */
export async function cancellationNotices(
  db: Db,
  sessionId: string,
  reason: string | null,
  affected: { id: string; userId: string }[],
): Promise<Notice[]> {
  if (affected.length === 0) return []
  const [session] = await db
    .select({ className: classTypes.name, startsAt: sessions.startsAt })
    .from(sessions)
    .innerJoin(classTypes, eq(classTypes.id, sessions.classTypeId))
    .where(eq(sessions.id, sessionId))
  if (!session) return []
  const { timeZone } = await getBookingSettings(db)
  const info = { ...session, timeZone }
  return affected.map((b) => ({
    userId: b.userId,
    kind: "session_cancelled" as const,
    refId: b.id,
    message: sessionCancelledMessage(info, reason),
  }))
}

/**
 * Recordatorios pendientes: plazas confirmadas de sesiones programadas que empiezan en las próximas
 * `REMINDER_WINDOW_MINUTES` y de cuentas activas. Idempotente: repetirlo no duplica avisos (sendNotices).
 */
export async function dueReminders(db: Db, now = new Date()): Promise<Notice[]> {
  const until = new Date(now.getTime() + REMINDER_WINDOW_MINUTES * 60_000)
  const rows = await db
    .select({ bookingId: bookings.id, userId: bookings.userId, className: classTypes.name, startsAt: sessions.startsAt })
    .from(bookings)
    .innerJoin(sessions, eq(sessions.id, bookings.sessionId))
    .innerJoin(classTypes, eq(classTypes.id, sessions.classTypeId))
    .innerJoin(profiles, eq(profiles.userId, bookings.userId))
    .where(
      and(
        eq(bookings.status, "confirmed"),
        eq(sessions.status, "scheduled"),
        gt(sessions.startsAt, now),
        lte(sessions.startsAt, until),
        eq(profiles.status, "active"),
      ),
    )
  if (rows.length === 0) return []
  const { timeZone } = await getBookingSettings(db)
  return rows.map((row) => ({
    userId: row.userId,
    kind: "reminder" as const,
    refId: row.bookingId,
    message: reminderMessage(toInfo(row, timeZone)),
  }))
}
