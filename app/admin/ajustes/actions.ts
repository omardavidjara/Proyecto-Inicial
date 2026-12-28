"use server"

import { refresh } from "next/cache"
import { z } from "zod"

import { saveBookingRules, saveGymIdentity } from "@/lib/dal"
import { bookingRulesSchema, gymIdentitySchema, type BookingRulesInput, type GymIdentityInput } from "@/lib/validation/settings"

// Ajustes del gimnasio (SPEC F11). La DAL exige administración (reglas) o desarrollador (nombre y zona horaria) y valida

export type SettingsFormState<T> = {
  saved?: boolean
  fieldErrors?: Partial<Record<keyof T, string>>
}

export async function saveBookingRulesAction(_prev: SettingsFormState<BookingRulesInput>, formData: FormData): Promise<SettingsFormState<BookingRulesInput>> {
  const input = {
    bookingWindowDays: formData.get("bookingWindowDays"),
    cancelDeadlineMinutes: formData.get("cancelDeadlineMinutes"),
    reminderMinutes: formData.get("reminderMinutes"),
  }
  const parsed = bookingRulesSchema.safeParse(input)
  if (!parsed.success) {
    const fields = z.flattenError(parsed.error).fieldErrors
    return {
      fieldErrors: {
        bookingWindowDays: fields.bookingWindowDays?.[0],
        cancelDeadlineMinutes: fields.cancelDeadlineMinutes?.[0],
        reminderMinutes: fields.reminderMinutes?.[0],
      },
    }
  }
  await saveBookingRules(input)
  refresh()
  return { saved: true }
}

export async function saveGymIdentityAction(_prev: SettingsFormState<GymIdentityInput>, formData: FormData): Promise<SettingsFormState<GymIdentityInput>> {
  const input = { name: formData.get("name"), timezone: formData.get("timezone") }
  const parsed = gymIdentitySchema.safeParse(input)
  if (!parsed.success) {
    const fields = z.flattenError(parsed.error).fieldErrors
    return { fieldErrors: { name: fields.name?.[0], timezone: fields.timezone?.[0] } }
  }
  await saveGymIdentity(input)
  refresh()
  return { saved: true }
}
