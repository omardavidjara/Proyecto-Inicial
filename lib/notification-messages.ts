// Textos de las notificaciones push (SPEC F10). Cortos: el móvil corta el título a unos 40 caracteres.
// Nunca datos de otras personas: cada aviso solo habla de quien lo recibe.
import type { PushMessage } from "@/lib/data/push"
import { toTimeKey } from "@/lib/dates"
import type { Role } from "@/lib/roles"

/** Alta aprobada: ya puede reservar */
export function accountApprovedMessage(): PushMessage {
  return {
    title: "Ya puedes reservar",
    body: "El gimnasio ha aprobado tu cuenta. Entra y reserva tu primera clase.",
    url: "/calendario",
  }
}

/** Aviso general. Quien solo es entrenador no entra en la zona de cliente: lo lee en la suya */
export function announcementMessage({ title, body }: { title: string; body: string }, role: Role): PushMessage {
  return { title, body, url: role === "coach" ? "/entrenador/avisos" : "/avisos" }
}

export type SessionInfo = { className: string; startsAt: Date; timeZone: string }

/** «Yoga, martes 3 de noviembre a las 18:30»: clase y momento en la zona del gimnasio */
function classWhen({ className, startsAt, timeZone }: SessionInfo): string {
  const day = new Intl.DateTimeFormat("es-ES", { timeZone, weekday: "long", day: "numeric", month: "long" }).format(startsAt)
  return `${className}, ${day} a las ${toTimeKey(startsAt, timeZone)}`
}

/** Salió de la lista de espera: ya tiene plaza */
export function waitlistPromotedMessage(info: SessionInfo): PushMessage {
  return { title: "¡Tienes plaza!", body: `Se ha liberado una plaza: ${classWhen(info)}.`, url: "/reservas" }
}

/** El gimnasio cancela la sesión: el motivo, si lo dio el administrador, va en el aviso */
export function sessionCancelledMessage(info: SessionInfo, reason: string | null): PushMessage {
  const why = reason?.trim() ? ` Motivo: ${reason.trim()}` : ""
  return { title: "Clase cancelada", body: `Se cancela ${classWhen(info)}.${why}`.slice(0, 200), url: "/reservas" }
}

/** Recordatorio de una clase próxima con plaza confirmada */
export function reminderMessage(info: SessionInfo): PushMessage {
  return { title: "Tu clase empieza pronto", body: `${classWhen(info)}.`, url: "/reservas" }
}
