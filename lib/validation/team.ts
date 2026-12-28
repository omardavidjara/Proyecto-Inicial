import { z } from "zod"

// Equipo (SPEC F11). El rol `developer` no se asigna desde la app: solo por terminal (ARCHITECTURE §2).
export const TEAM_ROLES = ["admin", "coach", "client"] as const
export type TeamRole = (typeof TEAM_ROLES)[number]

export const teamChangeSchema = z.object({
  userId: z.uuid(),
  role: z.enum(TEAM_ROLES),
  /** Solo cuenta en un administrador: un entrenador siempre imparte y un cliente nunca */
  isCoach: z.boolean().default(false),
})

export type TeamChangeInput = z.input<typeof teamChangeSchema>

/** Marca de entrenador que corresponde a un rol (restricciones `profiles_coach_is_coach` y `profiles_client_not_coach`) */
export function coachFlagFor(role: TeamRole, requested: boolean) {
  if (role === "coach") return true
  if (role === "client") return false
  return requested
}
