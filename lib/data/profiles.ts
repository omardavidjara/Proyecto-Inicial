import { and, eq, isNull, ne } from "drizzle-orm"

import { profiles } from "@/db/schema"
import type { SessionUser } from "@/lib/validation/auth"

import type { Db } from "./db"

/** Columnas del perfil que necesita la app para decidir permisos y mostrar el nombre */
const viewerColumns = {
  userId: profiles.userId,
  fullName: profiles.fullName,
  role: profiles.role,
  isCoach: profiles.isCoach,
  status: profiles.status,
  phone: profiles.phone,
} as const

export type Viewer = {
  userId: string
  fullName: string
  role: (typeof profiles.$inferSelect)["role"]
  isCoach: boolean
  status: (typeof profiles.$inferSelect)["status"]
  phone: string | null
}

/** Nombre inicial del perfil: el de la cuenta o, si no hay, la parte local del correo */
export function initialFullName(user: SessionUser) {
  const name = user.name?.trim()
  return name ? name : user.email.split("@")[0]
}

/**
 * Perfil del usuario de la sesión. Si es su primer inicio de sesión, lo crea como cliente pendiente
 * (ARCHITECTURE §2). Idempotente: dos peticiones simultáneas no crean dos perfiles.
 */
export async function ensureProfile(db: Db, user: SessionUser): Promise<Viewer> {
  const [existing] = await db.select(viewerColumns).from(profiles).where(eq(profiles.userId, user.id))
  if (existing) return existing

  await db
    .insert(profiles)
    .values({ userId: user.id, fullName: initialFullName(user) })
    .onConflictDoNothing({ target: profiles.userId })
  const [created] = await db.select(viewerColumns).from(profiles).where(eq(profiles.userId, user.id))
  return created
}

/**
 * Perfil de quien se acaba de registrar con correo: aún no tiene sesión (debe confirmar el correo), así que se
 * crea con el id que devuelve Neon Auth al registrar, de servidor a servidor. Queda pendiente (ARCHITECTURE §2).
 * Si ya existía (correo ya registrado), no cambia nada.
 */
export async function createSignUpProfile(db: Db, input: { userId: string; fullName: string; phone: string }) {
  await db
    .insert(profiles)
    .values({ userId: input.userId, fullName: input.fullName, phone: input.phone })
    .onConflictDoNothing({ target: profiles.userId })
}

/** Datos del propio perfil que se ven y editan en /perfil */
export async function getMyProfile(db: Db, viewer: Viewer) {
  const [row] = await db
    .select({ fullName: profiles.fullName, phone: profiles.phone, avatarUrl: profiles.avatarUrl })
    .from(profiles)
    .where(eq(profiles.userId, viewer.userId))
  return row ?? null
}

/** ¿Lo usa ya otra cuenta? `exceptUserId`: la propia (guardar el mismo teléfono no es un conflicto) */
export async function isPhoneTaken(db: Db, phone: string, exceptUserId?: string) {
  const [row] = await db
    .select({ userId: profiles.userId })
    .from(profiles)
    .where(and(eq(profiles.phone, phone), exceptUserId ? ne(profiles.userId, exceptUserId) : undefined))
    .limit(1)
  return Boolean(row)
}

/** El índice único `profiles_phone_uq` salta si dos cuentas guardan el mismo teléfono a la vez */
function isPhoneConflict(error: unknown) {
  const e = error as { code?: string; cause?: { code?: string } }
  return (e?.code ?? e?.cause?.code) === "23505"
}

export type UpdateProfileResult = "saved" | "phone_taken"

/** Cada uno edita solo su perfil (el de la sesión) y nunca uno ya eliminado. El teléfono no puede ser de otra cuenta */
export async function updateMyProfile(db: Db, viewer: Viewer, input: { fullName: string; phone: string }): Promise<UpdateProfileResult> {
  if (await isPhoneTaken(db, input.phone, viewer.userId)) return "phone_taken"
  try {
    await db
      .update(profiles)
      .set({ fullName: input.fullName, phone: input.phone })
      .where(and(eq(profiles.userId, viewer.userId), isNull(profiles.deletedAt)))
  } catch (error) {
    if (isPhoneConflict(error)) return "phone_taken"
    throw error
  }
  return "saved"
}

/** Cambia (o quita, con null) la foto del perfil de la sesión. Devuelve la anterior, para borrar el archivo */
export async function setMyAvatar(db: Db, viewer: Viewer, avatarUrl: string | null) {
  const [current] = await db.select({ avatarUrl: profiles.avatarUrl }).from(profiles).where(eq(profiles.userId, viewer.userId))
  const changed = await db
    .update(profiles)
    .set({ avatarUrl })
    .where(and(eq(profiles.userId, viewer.userId), isNull(profiles.deletedAt)))
    .returning({ userId: profiles.userId })
  return changed.length > 0 ? (current?.avatarUrl ?? null) : null
}
