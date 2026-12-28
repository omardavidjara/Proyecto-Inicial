import { and, asc, eq, ilike, inArray, isNull, ne, sql } from "drizzle-orm"

import { profiles } from "@/db/schema"
import type { Role } from "@/lib/roles"
import { coachFlagFor, type TeamRole } from "@/lib/validation/team"

import type { Db } from "./db"

// Equipo (SPEC F11). Solo el desarrollador: quien llama (lib/dal.ts) ya ha comprobado el rol. Solo se gestionan
// cuentas activas y no eliminadas; un `developer` nunca se toca desde aquí.

export const TEAM_PAGE_SIZE = 50

export type TeamMember = { userId: string; fullName: string; role: Role; isCoach: boolean }

const searchPattern = (query: string) => `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`

/**
 * Cuentas activas. Sin búsqueda: el personal (desarrolladores, administradores y entrenadores). Con búsqueda por
 * nombre: cualquier cuenta activa, para poder subir de rol a un cliente.
 */
export async function listTeam(db: Db, query?: string): Promise<TeamMember[]> {
  const q = query?.trim().slice(0, 80) ?? ""
  return db
    .select({ userId: profiles.userId, fullName: profiles.fullName, role: profiles.role, isCoach: profiles.isCoach })
    .from(profiles)
    .where(
      and(
        eq(profiles.status, "active"),
        isNull(profiles.deletedAt),
        q ? ilike(profiles.fullName, searchPattern(q)) : inArray(profiles.role, ["developer", "admin", "coach"]),
      ),
    )
    .orderBy(sql`case ${profiles.role} when 'developer' then 0 when 'admin' then 1 when 'coach' then 2 else 3 end`, asc(profiles.fullName))
    .limit(TEAM_PAGE_SIZE)
}

export type ChangeRoleResult = "done" | "not_found"

/**
 * Cambia el rol y la marca de entrenador. «No encontrada» cubre cuentas inexistentes, no activas, eliminadas o de
 * un `developer`: no se distingue entre ellas.
 */
export async function changeRole(db: Db, userId: string, role: TeamRole, isCoach: boolean): Promise<ChangeRoleResult> {
  const updated = await db
    .update(profiles)
    .set({ role, isCoach: coachFlagFor(role, isCoach), updatedAt: new Date() })
    .where(and(eq(profiles.userId, userId), eq(profiles.status, "active"), isNull(profiles.deletedAt), ne(profiles.role, "developer")))
    .returning({ userId: profiles.userId })
  return updated.length === 1 ? "done" : "not_found"
}
