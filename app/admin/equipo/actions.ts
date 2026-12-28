"use server"

import { refresh } from "next/cache"

import { changeTeamRole } from "@/lib/dal"

// Equipo (SPEC F11). La DAL exige ser desarrollador, valida los datos y no deja cambiar el rol propio

export type TeamActionResult = { ok: boolean; message: string }

const MESSAGES = {
  done: "Rol actualizado",
  invalid: "Datos no válidos. Recarga la página.",
  self: "No puedes cambiar tu propio rol.",
  not_found: "Esa cuenta ya no se puede cambiar (puede que se haya dado de baja o sea desarrollador). Recarga la lista.",
} as const

export async function changeRoleAction(userId: unknown, role: unknown, isCoach: unknown): Promise<TeamActionResult> {
  const outcome = await changeTeamRole({ userId, role, isCoach: isCoach === true })
  if (outcome === "done") refresh()
  return { ok: outcome === "done", message: MESSAGES[outcome] }
}
