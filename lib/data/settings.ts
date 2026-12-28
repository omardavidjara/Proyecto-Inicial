import { eq } from "drizzle-orm"

import { gymSettings } from "@/db/schema"
import { DEFAULT_BOOKING_RULES } from "@/lib/booking"
import { GYM_TIME_ZONE } from "@/lib/dates"
import type { BookingRulesInput, GymIdentityInput } from "@/lib/validation/settings"

import type { Db } from "./db"

// Ajustes del gimnasio (SPEC F11): una sola fila (id = 1). Permisos en lib/dal.ts: las reglas de reserva, administración;
// nombre y zona horaria, solo el desarrollador. Se escribe con «insertar o actualizar» por si faltara la fila.

export const DEFAULT_REMINDER_MINUTES = 120
export const DEFAULT_GYM_NAME = "Athlos Centro Deportivo"

export type GymSettings = BookingRulesInput & GymIdentityInput

const DEFAULTS: GymSettings = {
  name: DEFAULT_GYM_NAME,
  timezone: GYM_TIME_ZONE,
  reminderMinutes: DEFAULT_REMINDER_MINUTES,
  ...DEFAULT_BOOKING_RULES,
}

export async function getGymSettings(db: Db): Promise<GymSettings> {
  const [row] = await db
    .select({
      name: gymSettings.name,
      timezone: gymSettings.timezone,
      bookingWindowDays: gymSettings.bookingWindowDays,
      cancelDeadlineMinutes: gymSettings.cancelDeadlineMinutes,
      reminderMinutes: gymSettings.reminderMinutes,
    })
    .from(gymSettings)
    .where(eq(gymSettings.id, 1))
  return row ?? DEFAULTS
}

/** Minutos de antelación del recordatorio push (0 = sin recordatorio) */
export async function getReminderMinutes(db: Db): Promise<number> {
  const [row] = await db.select({ minutes: gymSettings.reminderMinutes }).from(gymSettings).where(eq(gymSettings.id, 1))
  return row?.minutes ?? DEFAULT_REMINDER_MINUTES
}

export async function saveBookingRules(db: Db, rules: BookingRulesInput): Promise<void> {
  await db
    .insert(gymSettings)
    .values({ id: 1, name: DEFAULT_GYM_NAME, ...rules })
    .onConflictDoUpdate({ target: gymSettings.id, set: { ...rules, updatedAt: new Date() } })
}

export async function saveGymIdentity(db: Db, identity: GymIdentityInput): Promise<void> {
  await db
    .insert(gymSettings)
    .values({ id: 1, ...identity })
    .onConflictDoUpdate({ target: gymSettings.id, set: { ...identity, updatedAt: new Date() } })
}
