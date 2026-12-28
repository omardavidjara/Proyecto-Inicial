import { z } from "zod"

// Ajustes del gimnasio (SPEC F11). Los límites respetan los `check` de `gym_settings` y evitan valores absurdos.
export const BOOKING_WINDOW_DAYS_MAX = 60
export const CANCEL_DEADLINE_MINUTES_MAX = 7 * 24 * 60
export const REMINDER_MINUTES_MAX = 24 * 60
export const GYM_NAME_MAX = 80

/** Número entero que llega de un formulario: solo cifras, dentro del rango */
const wholeNumber = (min: number, max: number, empty: string) =>
  z
    .string()
    .trim()
    .min(1, empty)
    .regex(/^\d+$/, "Escribe un número entero")
    .transform(Number)
    .pipe(z.number().min(min, `Mínimo ${min}`).max(max, `Máximo ${max}`))

/** Reglas de reserva: las edita administración */
export const bookingRulesSchema = z.object({
  bookingWindowDays: wholeNumber(1, BOOKING_WINDOW_DAYS_MAX, "Escribe los días de antelación"),
  cancelDeadlineMinutes: wholeNumber(0, CANCEL_DEADLINE_MINUTES_MAX, "Escribe el plazo de anulación"),
  reminderMinutes: wholeNumber(0, REMINDER_MINUTES_MAX, "Escribe los minutos del recordatorio"),
})

export type BookingRulesInput = z.infer<typeof bookingRulesSchema>

/** ¿Es una zona horaria IANA que el servidor conoce? */
export function isValidTimeZone(value: string) {
  try {
    new Intl.DateTimeFormat("es-ES", { timeZone: value })
    return true
  } catch {
    return false
  }
}

/** Ajustes técnicos: solo el desarrollador */
export const gymIdentitySchema = z.object({
  name: z.string().trim().min(1, "Escribe el nombre del gimnasio").max(GYM_NAME_MAX, `Máximo ${GYM_NAME_MAX} caracteres`),
  timezone: z
    .string()
    .trim()
    .min(1, "Escribe la zona horaria")
    .max(64, "Zona horaria no válida")
    .refine(isValidTimeZone, "Zona horaria no válida (por ejemplo, Europe/Madrid)"),
})

export type GymIdentityInput = z.infer<typeof gymIdentitySchema>
