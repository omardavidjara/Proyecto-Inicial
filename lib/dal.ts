// Capa de acceso a datos (ARCHITECTURE §6): la que de verdad protege. Verifica la sesión de Neon Auth,
// carga el perfil y aplica rol y estado. Las páginas, layouts y Server Actions llaman a estas funciones;
// nunca leen la base de datos ni la sesión por su cuenta.
import "server-only"

import { timingSafeEqual } from "node:crypto"

import * as Sentry from "@sentry/nextjs"
import { cookies, headers } from "next/headers"
import { after } from "next/server"
import { redirect, unstable_rethrow } from "next/navigation"
import { cache } from "react"
import { z } from "zod"

import { getDb, getTxDb } from "@/db"
import { getAuth } from "@/lib/auth"
import { anonymizeAccount } from "@/lib/data/account"
import * as agenda from "@/lib/data/agenda"
import * as announcements from "@/lib/data/announcements"
import * as bookingData from "@/lib/data/bookings"
import type { Promotion } from "@/lib/data/bookings"
import * as calendar from "@/lib/data/calendar"
import * as notices from "@/lib/data/notices"
import * as myBookings from "@/lib/data/my-bookings"
import * as classTypes from "@/lib/data/class-types"
import * as incidents from "@/lib/data/incidents"
import * as individualSessions from "@/lib/data/individual-sessions"
import * as clients from "@/lib/data/clients"
import * as memberships from "@/lib/data/memberships"
import * as plans from "@/lib/data/plans"
import * as push from "@/lib/data/push"
import * as schedule from "@/lib/data/schedule"
import * as gymSettings from "@/lib/data/settings"
import * as sessionDetail from "@/lib/data/session-detail"
import * as team from "@/lib/data/team"
import { clearLoginFailures, isLoginBlocked, recordLoginFailure } from "@/lib/data/login-attempts"
import { createSignUpProfile, ensureProfile, getMyProfile as selectMyProfile, isPhoneTaken, setMyAvatar, updateMyProfile, type Viewer } from "@/lib/data/profiles"
import { del } from "@vercel/blob"

import { agendaRange, parseAgendaParams } from "@/lib/agenda"
import { isOwnAvatarUrl } from "@/lib/avatar"
import { summarizeCoachPeriod, summarizeCoaches } from "@/lib/coach-summary"
import { addDays, startOfMonth, toDateKey } from "@/lib/dates"
import { clientIp, limitKeys, type LimitScope } from "@/lib/login-limit"
import { canDeleteAuthUsers, deleteAuthUser } from "@/lib/neon-admin"
import { accountApprovedMessage, announcementMessage } from "@/lib/notification-messages"
import { pushPublicKey, webPushSender } from "@/lib/push"
import { canAccessArea, COMPLETE_PROFILE_PATH, homePathFor, LOGIN_PATH, mustCompleteProfile, PENDING_PATH, type Area, type ProfileStatus } from "@/lib/roles"
import type { AnnouncementInput } from "@/lib/validation/announcements"
import { sessionUserSchema, type SessionUser } from "@/lib/validation/auth"
import { pushEndpointSchema, pushSubscriptionSchema } from "@/lib/validation/push"
import type { ClassTypeInput } from "@/lib/validation/class-types"
import { INCIDENT_MAX_LIMIT, INCIDENT_PAGE_SIZE, type IncidentInput, type IncidentStatus, type NewIncidentInput } from "@/lib/validation/incidents"
import type { PlanInput } from "@/lib/validation/plans"
import { bookingRulesSchema, gymIdentitySchema } from "@/lib/validation/settings"
import { teamChangeSchema } from "@/lib/validation/team"
import type { IndividualSessionInput, OneOffSessionInput, ScheduleSlotInput, SessionInput } from "@/lib/validation/schedule"

/** Usuario de la sesión verificada, o `null`. Una sola comprobación por render (`cache`). */
export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  // Marca la página como dinámica antes de llamar al SDK, que capturaría esa señal de Next y la
  // registraría como error durante el build
  await cookies()
  try {
    const { data } = await getAuth().getSession()
    const parsed = sessionUserSchema.safeParse(data?.user)
    return parsed.success ? parsed.data : null
  } catch (error) {
    // Señales internas de Next (render dinámico, redirect…): siguen su curso
    unstable_rethrow(error)
    // Con cookies de una sesión que ya no vale (caducada, cerrada en otro sitio o de una cuenta eliminada), Neon
    // Auth pide borrarlas y el SDK intenta hacerlo, pero una página no puede escribir cookies: es "sin sesión".
    // Las páginas privadas no llegan aquí con ellas (proxy.ts las renueva o las borra); /login sí.
    return null
  }
})

/** Perfil de quien consulta (se crea en su primer inicio de sesión), o `null` sin sesión. */
export const getViewer = cache(async (): Promise<Viewer | null> => {
  const user = await getSessionUser()
  if (!user) return null
  return ensureProfile(getDb(), user)
})

/** Exige sesión; sin ella, a /login. Admite perfiles pendientes o de baja (para /pendiente). */
export async function requireViewer(): Promise<Viewer> {
  const viewer = await getViewer()
  if (!viewer) redirect(LOGIN_PATH)
  return viewer
}

/**
 * Exige sesión, datos de contacto completos, perfil activo y permiso para la zona. Si falta algo, lleva a
 * donde corresponde: sin sesión → /login; sin nombre y apellidos o teléfono → /completar-perfil;
 * pendiente o de baja → /pendiente; otra zona → su inicio.
 */
export async function requireArea(area: Area): Promise<Viewer> {
  const viewer = await requireActiveViewer()
  if (!canAccessArea(viewer, area)) redirect(homePathFor(viewer))
  return viewer
}

/** Exige sesión, datos de contacto completos y perfil activo, sea cual sea la zona */
async function requireActiveViewer(): Promise<Viewer> {
  const viewer = await requireViewer()
  if (mustCompleteProfile(viewer)) redirect(COMPLETE_PROFILE_PATH)
  if (viewer.status !== "active") redirect(PENDING_PATH)
  return viewer
}

// ── Avisos push (F10) ─────────────────────────────────────────────────────────────────────────────────────

/**
 * Activar los avisos en este navegador. Vale para cualquier estado de la cuenta: quien espera el alta quiere
 * saber cuándo se la aprueban. La suscripción llega del navegador: se valida aquí
 */
export async function saveMyPushDevice(subscription: unknown): Promise<boolean> {
  const viewer = await requireViewer()
  const parsed = pushSubscriptionSchema.safeParse(subscription)
  if (!parsed.success || !pushPublicKey()) return false
  await push.savePushDevice(getDb(), viewer.userId, parsed.data)
  return true
}

/** Desactivar los avisos en este navegador (o al cerrar sesión): solo un dispositivo propio */
export async function removeMyPushDevice(endpoint: unknown): Promise<void> {
  const parsed = pushEndpointSchema.safeParse(endpoint)
  if (!parsed.success) return
  const viewer = await getViewer()
  if (!viewer) return
  await push.removePushDevice(getDb(), viewer.userId, parsed.data)
}

/** Envía los avisos cuando ya se ha respondido: un servicio de push lento no retrasa la pantalla */
function notifyAfterResponse(notices: push.Notice[]) {
  if (notices.length === 0 || !pushPublicKey()) return
  after(() => push.sendNotices(getDb(), webPushSender, notices).then(
    () => {},
    (error) => Sentry.captureException(error),
  ))
}

/** «Tienes plaza» para quien sale de la lista de espera. Un fallo al preparar el aviso no estropea la operación */
async function notifyPromotions(promotions: Promotion[]) {
  if (promotions.length === 0 || !pushPublicKey()) return
  try {
    notifyAfterResponse(await notices.promotionNotices(getDb(), promotions))
  } catch (error) {
    Sentry.captureException(error)
  }
}

// ── Avisos generales (F10) ────────────────────────────────────────────────────────────────────────────────
// Los lee cualquier cuenta activa; publicar y eliminar es de administración.

const announcementIdSchema = z.uuid()

/** Una página de avisos; `cursor` llega del navegador y se valida en la capa de datos */
export async function listAnnouncements(cursor?: unknown) {
  await requireActiveViewer()
  return announcements.listAnnouncements(getDb(), { cursor })
}

/** Los últimos avisos de «Inicio» */
export async function getLatestAnnouncements(limit: number) {
  await requireActiveViewer()
  return (await announcements.listAnnouncements(getDb(), { limit })).items
}

/** Zona horaria del gimnasio para las fechas de los avisos */
export async function getAnnouncementsTimeZone() {
  await requireActiveViewer()
  return (await bookingData.getBookingSettings(getDb())).timeZone
}

export async function hasUnreadAnnouncements() {
  const viewer = await requireActiveViewer()
  return announcements.hasUnreadAnnouncements(getDb(), viewer.userId)
}

export async function markAnnouncementsSeen() {
  const viewer = await requireActiveViewer()
  await announcements.markAnnouncementsSeen(getDb(), viewer.userId)
}

/** Publica el aviso y, ya respondida la petición, lo envía por push a todas las cuentas activas */
export async function publishAnnouncement(input: AnnouncementInput) {
  const viewer = await requireArea("admin")
  const db = getDb()
  const announcement = await announcements.createAnnouncement(db, viewer.userId, input)
  const recipients = await announcements.listAnnouncementRecipients(db)
  notifyAfterResponse(
    recipients.map(({ userId, role }) => ({
      userId,
      kind: "announcement" as const,
      refId: announcement.id,
      message: announcementMessage(announcement, role),
    })),
  )
}

export async function deleteAnnouncement(id: unknown) {
  await requireArea("admin")
  const parsed = announcementIdSchema.safeParse(id)
  if (!parsed.success) return false
  return announcements.deleteAnnouncement(getDb(), parsed.data)
}

// ── Equipo y ajustes del gimnasio (SPEC F11) ──────────────────────────────────────────────────────────────

/** Solo el desarrollador (ARCHITECTURE §5): un administrador va a su inicio */
async function requireDeveloper(): Promise<Viewer> {
  const viewer = await requireArea("admin")
  if (viewer.role !== "developer") redirect(homePathFor(viewer))
  return viewer
}

/** Personal del gimnasio o, con búsqueda por nombre, cualquier cuenta activa. `viewerId` marca la cuenta propia */
export async function listTeam(query?: unknown) {
  const viewer = await requireDeveloper()
  const members = await team.listTeam(getDb(), typeof query === "string" ? query : undefined)
  return { members, viewerId: viewer.userId }
}

/** ¿Es desarrollador quien consulta? Para mostrar u ocultar enlaces en la zona de administración */
export async function isDeveloperViewer() {
  const viewer = await requireArea("admin")
  return viewer.role === "developer"
}

export type TeamChangeOutcome = "done" | "invalid" | "self" | "not_found"

/** Cambia el rol y la marca de entrenador de otra cuenta. Nadie cambia el suyo: así no se queda sin acceso */
export async function changeTeamRole(input: unknown): Promise<TeamChangeOutcome> {
  const viewer = await requireDeveloper()
  const parsed = teamChangeSchema.safeParse(input)
  if (!parsed.success) return "invalid"
  if (parsed.data.userId === viewer.userId) return "self"
  return team.changeRole(getDb(), parsed.data.userId, parsed.data.role, parsed.data.isCoach)
}

/** Ajustes del gimnasio (administración los ve; el desarrollador edita además nombre y zona horaria) */
export async function getGymSettings() {
  await requireArea("admin")
  return gymSettings.getGymSettings(getDb())
}

/** Guarda las reglas de reserva. `null` si los datos no valen */
export async function saveBookingRules(input: unknown) {
  await requireArea("admin")
  const parsed = bookingRulesSchema.safeParse(input)
  if (!parsed.success) return null
  await gymSettings.saveBookingRules(getDb(), parsed.data)
  return parsed.data
}

/** Guarda nombre y zona horaria. `null` si los datos no valen */
export async function saveGymIdentity(input: unknown) {
  await requireDeveloper()
  const parsed = gymIdentitySchema.safeParse(input)
  if (!parsed.success) return null
  await gymSettings.saveGymIdentity(getDb(), parsed.data)
  return parsed.data
}

/** Zona horaria del gimnasio (`gym_settings`, SPEC F11): la que decide qué día es «hoy» */
async function gymTimeZone() {
  return (await bookingData.getBookingSettings(getDb())).timeZone
}

/** Zona del gimnasio y «hoy» en ella, para las pantallas y acciones de administración que muestran o validan fechas */
export async function getGymClock() {
  await requireArea("admin")
  const timeZone = await gymTimeZone()
  return { timeZone, today: toDateKey(new Date(), timeZone) }
}

/** Mi tarifa de hoy y las clases que me quedan en el periodo (solo las del usuario de la sesión) */
export async function getMyPlanSummary() {
  const viewer = await requireArea("client")
  return memberships.getPlanSummary(getDb(), viewer.userId, toDateKey(new Date(), await gymTimeZone()))
}

/** Nombre de pila para el saludo de «Inicio» */
export async function getMyFirstName() {
  const viewer = await requireArea("client")
  return viewer.fullName.trim().split(/\s+/)[0] ?? ""
}

/** Mis próximas reservas (vivas) */
export async function getMyUpcomingBookings() {
  const viewer = await requireArea("client")
  return myBookings.listUpcomingBookings(getDb(), viewer.userId)
}

/** Mi próxima clase confirmada, o `null` */
export async function getMyNextBooking() {
  const viewer = await requireArea("client")
  return myBookings.getNextConfirmedBooking(getDb(), viewer.userId)
}

/** Una página de mi historial; `cursor` llega del navegador y se valida en la capa de datos */
export async function getMyBookingHistory(cursor?: unknown) {
  const viewer = await requireArea("client")
  return myBookings.listBookingHistory(getDb(), viewer.userId, { cursor })
}

// ── Calendario y reservas (F5) ──────────────────────────────────────────────────────────────────────────
// Cliente, administrador y desarrollador reservan para sí (ARCHITECTURE §6); el entrenador sin rol de
// administración no entra en la zona de cliente. Siempre con el usuario de la sesión.

/** Reglas de reserva y zona horaria del gimnasio */
export async function getBookingSettings() {
  await requireArea("client")
  return bookingData.getBookingSettings(getDb())
}

/** Sesiones de un día con mis reservas */
export async function getMyCalendarDay(day: string) {
  const viewer = await requireArea("client")
  return calendar.listDaySessions(getDb(), viewer.userId, day)
}

/** Sesiones de `from` a `to` (días incluidos) con mis reservas: semana y mes del calendario */
export async function getMyCalendarBetween(from: string, to: string) {
  const viewer = await requireArea("client")
  return calendar.listSessionsBetween(getDb(), viewer.userId, from, to)
}

/** Una sesión con mi reserva, o `null` */
export async function getMyCalendarSession(sessionId: unknown) {
  const viewer = await requireArea("client")
  return calendar.getCalendarSession(getDb(), viewer.userId, sessionId)
}

/** Mi reserva viva que quiero cambiar de sesión, o `null` */
export async function getMyBookingToChange(bookingId: unknown) {
  const viewer = await requireArea("client")
  return calendar.getMyLiveBooking(getDb(), viewer.userId, bookingId)
}

export async function bookMySession(sessionId: unknown) {
  const viewer = await requireArea("client")
  return bookingData.bookSession(getTxDb(), viewer.userId, sessionId)
}

export async function cancelMyBooking(bookingId: unknown) {
  const viewer = await requireArea("client")
  const promotions: Promotion[] = []
  const result = await bookingData.cancelBooking(getTxDb(), viewer.userId, bookingId, new Date(), promotions)
  await notifyPromotions(promotions)
  return result
}

export async function changeMyBooking(bookingId: unknown, sessionId: unknown) {
  const viewer = await requireArea("client")
  const promotions: Promotion[] = []
  const result = await bookingData.changeBooking(getTxDb(), viewer.userId, bookingId, sessionId, new Date(), promotions)
  await notifyPromotions(promotions)
  return result
}

// ── Límite de intentos de inicio de sesión (lib/data/login-attempts.ts) ──────────────────────────────────
// Si la base de datos falla, se deja pasar el intento y se avisa a Sentry: un fallo del límite no debe impedir
// entrar a nadie (Neon Auth sigue comprobando la contraseña).

async function limitKeysFor(scope: LimitScope, email: string) {
  const secret = process.env.NEON_AUTH_COOKIE_SECRET
  if (!secret) throw new Error("Falta NEON_AUTH_COOKIE_SECRET (ver .env.example)")
  return limitKeys(scope, email, clientIp(await headers()), secret)
}

const loginKeysFor = (email: string) => limitKeysFor("login", email)

async function failOpen<T>(fallback: T, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    Sentry.captureException(error)
    return fallback
  }
}

/** ¿Hay demasiados intentos fallidos recientes para este correo o esta IP? */
export function isLoginRateLimited(email: string) {
  return failOpen(false, async () => isLoginBlocked(getDb(), await loginKeysFor(email)))
}

/** Correo o contraseña incorrectos: cuenta para el límite */
export function noteLoginFailure(email: string) {
  return failOpen(undefined, async () => recordLoginFailure(getDb(), await loginKeysFor(email)))
}

/** Inicio de sesión correcto: el correo vuelve a empezar de cero */
export function noteLoginSuccess(email: string) {
  return failOpen(undefined, async () => clearLoginFailures(getDb(), await loginKeysFor(email)))
}

// ── Registro (F1) ───────────────────────────────────────────────────────────────────────────────────────

/** ¿Demasiados registros o códigos de verificación recientes con este correo o desde esta IP? */
export function isRateLimited(scope: Exclude<LimitScope, "login">, email: string) {
  return failOpen(false, async () => isLoginBlocked(getDb(), await limitKeysFor(scope, email)))
}

/** Registro: cuenta cada intento (frena la creación masiva). Verificación: cuenta cada código incorrecto o reenvío */
export function noteAttempt(scope: Exclude<LimitScope, "login">, email: string) {
  return failOpen(undefined, async () => recordLoginFailure(getDb(), await limitKeysFor(scope, email)))
}

/** Perfil pendiente con el teléfono del registro. `userId` viene de Neon Auth, nunca del navegador */
export async function saveSignUpProfile(input: { userId: string; fullName: string; phone: string }) {
  await createSignUpProfile(getDb(), input)
}

// ── Perfil (F1) ─────────────────────────────────────────────────────────────────────────────────────────

/** Mi perfil, con el correo de la cuenta. Vale para cualquier estado (pendiente y baja también lo ven) */
export async function getMyProfile() {
  const viewer = await requireViewer()
  const [user, profile] = await Promise.all([getSessionUser(), selectMyProfile(getDb(), viewer)])
  return { viewer, email: user?.email ?? "", fullName: profile?.fullName ?? viewer.fullName, phone: profile?.phone ?? null, avatarUrl: profile?.avatarUrl ?? null }
}

/** Guarda nombre y teléfono del usuario de la sesión. `phone_taken`: el teléfono ya es de otra cuenta */
export async function saveMyProfile(input: { fullName: string; phone: string }) {
  const viewer = await requireViewer()
  return updateMyProfile(getDb(), viewer, input)
}

/** Registro: ¿ya hay una cuenta con este teléfono? (aún no hay sesión; el teléfono ya llega normalizado) */
export async function isPhoneRegistered(phone: string) {
  return isPhoneTaken(getDb(), phone)
}

// ── Altas y bajas de clientes (F1, solo administración) ─────────────────────────────────────────────────
// El id del cliente llega del navegador: se valida y solo se acepta en estas acciones de administrador
// (ARCHITECTURE §6). Cada una devuelve false si el cambio no encaja con el estado actual.

const clientIdSchema = z.uuid()
const planIdSchema = z.uuid()

// Búsqueda y "Ver más" llegan por la URL: lo que no encaja se ignora (sin búsqueda, primera página)
const clientQuerySchema = z.string().trim().max(60).catch("")
const clientLimitSchema = z.coerce.number().int().min(clients.CLIENT_PAGE_SIZE).max(clients.CLIENT_MAX_LIMIT).catch(clients.CLIENT_PAGE_SIZE)

export async function listClientsForAdmin(status: ProfileStatus, query?: unknown, limit?: unknown) {
  await requireArea("admin")
  const today = toDateKey(new Date(), await gymTimeZone())
  return clients.listClients(getDb(), status, { query: clientQuerySchema.parse(query), limit: clientLimitSchema.parse(limit) }, today)
}

export async function countClientsForAdmin(query?: unknown) {
  await requireArea("admin")
  return clients.countClientsByStatus(getDb(), clientQuerySchema.parse(query))
}

/** Tarifas activas para elegir al aprobar, reactivar o cambiar la tarifa */
export async function listActivePlansForAdmin() {
  await requireArea("admin")
  return (await plans.listPlans(getDb(), toDateKey(new Date(), await gymTimeZone()))).filter((plan) => plan.isActive)
}

/** Historial de tarifas de los clientes de la lista */
export async function listMembershipsForAdmin(userIds: string[]) {
  await requireArea("admin")
  return memberships.listMemberships(getDb(), userIds.filter((id) => clientIdSchema.safeParse(id).success))
}

/** Días del resumen de actividad de la ficha */
export const CLIENT_ACTIVITY_DAYS = 30

/**
 * Ficha de un cliente (SPEC F8): datos, correo, tarifa con clases restantes e historial, próximas reservas,
 * primera página del historial y resumen de 30 días. `null` si el id no es válido o no es un cliente
 */
export async function getClientProfileForAdmin(userId: unknown) {
  await requireArea("admin")
  const parsed = clientIdSchema.safeParse(userId)
  if (!parsed.success) return null
  const db = getDb()
  const settings = await bookingData.getBookingSettings(db)
  const now = new Date()
  const today = toDateKey(now, settings.timeZone)
  const client = await clients.getClient(db, parsed.data, today)
  if (!client) return null
  const id = client.userId
  const [email, plan, planHistory, upcoming, history, activity, clientIncidents] = await Promise.all([
    clients.getAuthEmail(db, id),
    memberships.getPlanSummary(db, id, today),
    memberships.listMemberships(db, [id]),
    myBookings.listUpcomingBookings(db, id, now),
    myBookings.listBookingHistory(db, id, { now }),
    clients.summarizeClientActivity(db, id, new Date(now.getTime() - CLIENT_ACTIVITY_DAYS * 86_400_000), now),
    incidents.listClientIncidents(db, id),
  ])
  return {
    client,
    email,
    plan,
    planHistory: planHistory.get(id) ?? [],
    upcoming,
    history,
    activity,
    incidents: clientIncidents,
    today,
    timeZone: settings.timeZone,
  }
}

/** Siguiente página del historial de un cliente; el cursor se valida en la capa de datos */
export async function getClientHistoryForAdmin(userId: unknown, cursor: unknown) {
  await requireArea("admin")
  const parsed = clientIdSchema.safeParse(userId)
  const db = getDb()
  const settings = await bookingData.getBookingSettings(db)
  if (!parsed.success || !(await clients.getClient(db, parsed.data))) return { page: { items: [], nextCursor: null }, timeZone: settings.timeZone }
  return { page: await myBookings.listBookingHistory(db, parsed.data, { cursor }), timeZone: settings.timeZone }
}

export async function countPendingClientsForAdmin() {
  await requireArea("admin")
  return clients.countPendingClients(getDb())
}

export type ClientDecision = "approve" | "reject" | "deactivate" | "reactivate"
export type DecisionOutcome = "done" | "conflict" | "plan_not_found"

/** Al aprobar o reactivar se puede elegir una tarifa (opcional): se valida aquí y empieza hoy */
export async function decideClient(decision: ClientDecision, userId: unknown, planId: unknown = null): Promise<DecisionOutcome> {
  await requireArea("admin")
  const parsed = clientIdSchema.safeParse(userId)
  if (!parsed.success) return "conflict"
  const plan = planId == null || planId === "" ? null : planIdSchema.safeParse(planId)
  if (plan && !plan.success) return "plan_not_found"
  const planIdValue = plan ? plan.data : null
  const today = toDateKey(new Date(), await gymTimeZone())
  switch (decision) {
    // Transacciones (perfil + tarifa o reservas): necesitan el Pool, el driver HTTP no las admite
    case "approve": {
      const outcome = await clients.approveClient(getTxDb(), parsed.data, planIdValue, today)
      if (outcome === "done") notifyAfterResponse([{ userId: parsed.data, kind: "account_approved", refId: null, message: accountApprovedMessage() }])
      return outcome
    }
    case "reactivate":
      return clients.reactivateClient(getTxDb(), parsed.data, planIdValue, today)
    case "reject":
      return (await clients.rejectClient(getDb(), parsed.data)) ? "done" : "conflict"
    case "deactivate":
    {
      const promotions: Promotion[] = []
      const done = await clients.deactivateClient(getTxDb(), parsed.data, today, undefined, promotions)
      await notifyPromotions(promotions)
      return done ? "done" : "conflict"
    }
  }
}

/** Cambiar o quitar (sin tarifa) la tarifa de un cliente activo desde hoy o una fecha futura */
export async function changeClientPlan(userId: unknown, planId: string | null, startsOn: string): Promise<clients.ChangePlanResult> {
  await requireArea("admin")
  const parsed = clientIdSchema.safeParse(userId)
  if (!parsed.success) return "not_found"
  return clients.changeClientPlan(getTxDb(), parsed.data, planId, startsOn)
}

// ── Tipos de clase (F2, solo administración) ────────────────────────────────────────────────────────────
// El id llega del navegador: se valida aquí. Un id que no existe devuelve "not_found" / false.

const classTypeIdSchema = z.uuid()

export async function listClassTypesForAdmin() {
  await requireArea("admin")
  return classTypes.listClassTypes(getDb())
}

/** Crea (sin id) o edita un tipo de clase */
export async function saveClassType(id: unknown, input: ClassTypeInput): Promise<classTypes.SaveResult> {
  await requireArea("admin")
  if (id == null) return classTypes.createClassType(getDb(), input)
  const parsed = classTypeIdSchema.safeParse(id)
  if (!parsed.success) return "not_found"
  return classTypes.updateClassType(getDb(), parsed.data, input)
}

export async function setClassTypeActive(id: unknown, isActive: boolean) {
  await requireArea("admin")
  const parsed = classTypeIdSchema.safeParse(id)
  if (!parsed.success) return false
  return classTypes.setClassTypeActive(getDb(), parsed.data, isActive)
}

export async function deleteClassType(id: unknown): Promise<classTypes.DeleteResult> {
  await requireArea("admin")
  const parsed = classTypeIdSchema.safeParse(id)
  if (!parsed.success) return "not_found"
  return classTypes.deleteClassType(getDb(), parsed.data)
}

// ── Tarifas (F4, solo administración) ─────────────────────────────────────────────────────────────────


export async function listPlansForAdmin() {
  await requireArea("admin")
  return plans.listPlans(getDb(), toDateKey(new Date(), await gymTimeZone()))
}

/** Crea (sin id) o edita una tarifa */
export async function savePlan(id: unknown, input: PlanInput): Promise<plans.SaveResult> {
  await requireArea("admin")
  if (id == null) return plans.createPlan(getDb(), input)
  const parsed = planIdSchema.safeParse(id)
  if (!parsed.success) return "not_found"
  return plans.updatePlan(getDb(), parsed.data, input)
}

export async function setPlanActive(id: unknown, isActive: boolean) {
  await requireArea("admin")
  const parsed = planIdSchema.safeParse(id)
  if (!parsed.success) return false
  return plans.setPlanActive(getDb(), parsed.data, isActive)
}

export async function deletePlan(id: unknown): Promise<plans.DeleteResult> {
  await requireArea("admin")
  const parsed = planIdSchema.safeParse(id)
  if (!parsed.success) return "not_found"
  return plans.deletePlan(getDb(), parsed.data)
}

// ── Horario (F3, solo administración) ───────────────────────────────────────────────────────────────────
// Las escrituras tocan la franja y sus sesiones a la vez: transacción, con el Pool (getTxDb).

// Id de una franja o de una sesión
const scheduleIdSchema = z.uuid()

export async function getScheduleForAdmin() {
  await requireArea("admin")
  const db = getDb()
  const [slots, types, coaches] = await Promise.all([
    schedule.listScheduleSlots(db),
    classTypes.listClassTypes(db),
    schedule.listCoaches(db),
  ])
  return { slots, classTypes: types, coaches }
}

/** Crea (sin id) o edita una franja de la plantilla */
export async function saveScheduleSlot(id: unknown, input: ScheduleSlotInput): Promise<schedule.SaveResult> {
  await requireArea("admin")
  if (id == null) return schedule.createScheduleSlot(getTxDb(), input)
  const parsed = scheduleIdSchema.safeParse(id)
  if (!parsed.success) return "not_found"
  return schedule.updateScheduleSlot(getTxDb(), parsed.data, input)
}

export async function setScheduleSlotActive(id: unknown, isActive: boolean) {
  await requireArea("admin")
  const parsed = scheduleIdSchema.safeParse(id)
  if (!parsed.success) return false
  return schedule.setScheduleSlotActive(getTxDb(), parsed.data, isActive)
}

export async function deleteScheduleSlot(id: unknown): Promise<schedule.DeleteResult> {
  await requireArea("admin")
  const parsed = scheduleIdSchema.safeParse(id)
  if (!parsed.success) return "not_found"
  return schedule.deleteScheduleSlot(getTxDb(), parsed.data)
}

export async function getUpcomingSessionsForAdmin() {
  await requireArea("admin")
  const db = getDb()
  const [sessionRows, types, coaches, timeZone] = await Promise.all([
    schedule.listUpcomingSessions(db),
    classTypes.listClassTypes(db),
    schedule.listCoaches(db),
    gymTimeZone(),
  ])
  return { sessions: sessionRows, classTypes: types, coaches, timeZone }
}

/** Crea una sesión suelta (sin id) o edita una sesión */
export async function saveSession(id: unknown, input: SessionInput | OneOffSessionInput): Promise<schedule.SessionSaveResult> {
  await requireArea("admin")
  if (id == null) return "classTypeId" in input ? schedule.createOneOffSession(getTxDb(), input) : "invalid_class_type"
  const parsed = scheduleIdSchema.safeParse(id)
  if (!parsed.success) return "not_found"
  const promotions: Promotion[] = []
  const result = await schedule.updateSession(getTxDb(), parsed.data, input, new Date(), promotions)
  await notifyPromotions(promotions)
  return result
}

export async function cancelSession(id: unknown, reason: string | null): Promise<schedule.CancelSessionResult> {
  await requireArea("admin")
  const parsed = scheduleIdSchema.safeParse(id)
  if (!parsed.success) return { result: "not_found" }
  const affected: { id: string; userId: string }[] = []
  const result = await schedule.cancelSession(getTxDb(), parsed.data, reason, new Date(), affected)
  if (affected.length > 0 && pushPublicKey()) {
    try {
      notifyAfterResponse(await notices.cancellationNotices(getDb(), parsed.data, reason, affected))
    } catch (error) {
      Sentry.captureException(error)
    }
  }
  return result
}

/**
 * Generación diaria de sesiones (api/cron/generate-sessions). Sin sesión de usuario: la protege CRON_SECRET,
 * que Vercel Cron envía como `Authorization: Bearer …`. Devuelve null si la cabecera no es válida.
 */
export async function generateSessionsFromCron(authorization: string | null) {
  if (!isCronAuthorized(authorization)) return null
  return schedule.generateSessions(getDb())
}

/**
 * Recordatorios 2 h antes (api/cron/reminders), mismo secreto que la generación. Idempotente: se puede llamar cada
 * pocos minutos (cron-job.org con respaldo de GitHub Actions) sin duplicar avisos. Devuelve cuántos se enviaron,
 * o null si la cabecera no es válida. Espera al envío: aquí no hay respuesta que adelantar.
 */
export async function sendRemindersFromCron(authorization: string | null): Promise<number | null> {
  if (!isCronAuthorized(authorization)) return null
  if (!pushPublicKey()) return 0
  const db = getDb()
  return push.sendNotices(db, webPushSender, await notices.dueReminders(db))
}

function isCronAuthorized(authorization: string | null) {
  const secret = process.env.CRON_SECRET
  if (!secret || !authorization) return false
  const expected = Buffer.from(`Bearer ${secret}`)
  const received = Buffer.from(authorization)
  return expected.length === received.length && timingSafeEqual(expected, received)
}

// ── Foto de perfil (F1) ─────────────────────────────────────────────────────────────────────────────────

/** Borra el archivo anterior de Blob (gratis). Si falla, solo queda un archivo huérfano: se avisa a Sentry */
async function deleteBlob(url: string | null) {
  if (url) await del(url).catch((error) => Sentry.captureException(error))
}

/** Guarda la foto recién subida. Solo se acepta una URL de nuestro almacén y de la carpeta del usuario */
export async function saveMyAvatar(url: unknown) {
  const viewer = await requireViewer()
  if (!isOwnAvatarUrl(url, viewer.userId, process.env.BLOB_READ_WRITE_TOKEN)) return false
  const previous = await setMyAvatar(getDb(), viewer, url as string)
  if (previous !== url) await deleteBlob(previous)
  return true
}

/** Quita la foto (retirar el consentimiento, /privacidad §3) y borra el archivo */
export async function removeMyAvatar() {
  const viewer = await requireViewer()
  await deleteBlob(await setMyAvatar(getDb(), viewer, null))
}

// ── Eliminar mi cuenta (F1) ─────────────────────────────────────────────────────────────────────────────

export type DeleteAccountResult = "deleted" | "developer" | "unavailable" | "failed"

/** ¿Puede quien consulta eliminar su cuenta desde la app? (el desarrollador no; en previews no está configurado) */
export async function accountDeletion() {
  const viewer = await requireViewer()
  if (viewer.role === "developer") return "developer" as const
  return canDeleteAuthUsers() ? ("available" as const) : ("unavailable" as const)
}

/**
 * Anonimiza el perfil (y anula reservas futuras y dispositivos), borra la foto y borra el acceso en Neon Auth.
 * Repetible: si Neon Auth falla, el perfil ya está anonimizado y se puede volver a intentar.
 */
export async function deleteMyAccount(): Promise<DeleteAccountResult> {
  const viewer = await requireViewer()
  if (viewer.role === "developer") return "developer"
  if (!canDeleteAuthUsers()) return "unavailable"

  // Transacción: necesita el Pool (el driver HTTP no las admite)
  const promotions: Promotion[] = []
  const anonymized = await anonymizeAccount(getTxDb(), viewer.userId, undefined, promotions)
  await notifyPromotions(promotions)
  await deleteBlob(anonymized?.avatarUrl ?? null)
  try {
    await deleteAuthUser(viewer.userId)
  } catch (error) {
    Sentry.captureException(error)
    return "failed"
  }
  return "deleted"
}

// ── Agenda y anulaciones tardías (F6, solo administración) ──────────────────────────────────────────────

/** «Hoy»: sesiones del día y las primeras anulaciones tardías pendientes (con el total) */
export async function getAdminToday(lateLimit: number) {
  await requireArea("admin")
  const db = getDb()
  const today = toDateKey(new Date(), await gymTimeZone())
  const [daySessions, late, lateCount] = await Promise.all([
    agenda.listSessionsBetween(db, today, today),
    agenda.listPendingLateCancellations(db, lateLimit),
    agenda.countPendingLateCancellations(db),
  ])
  return { today, sessions: daySessions, late, lateCount }
}

/** Agenda: ?vista y ?fecha llegan del navegador y se validan aquí (si no valen, vista Día de hoy) */
export async function getAdminAgenda(params: { vista?: unknown; fecha?: unknown }) {
  await requireArea("admin")
  const today = toDateKey(new Date(), await gymTimeZone())
  const { view, date } = parseAgendaParams(params, today)
  const range = agendaRange(view, date)
  const rows = await agenda.listSessionsBetween(getDb(), range.from, range.to)
  return { today, view, date, range, sessions: rows }
}

// ── Mi semana del entrenador (F7): solo las sesiones con coach_id = el usuario de la sesión ─────────────────

/**
 * Semana (lunes a domingo) o mes que contiene `fecha` (o `semana`, el enlace antiguo; si no es válida, hoy), con
 * el resumen de clases impartidas del periodo
 */
export async function getCoachPeriod(params: CoachPeriodParams) {
  const viewer = await requireArea("coach")
  return coachPeriodFor(viewer.userId, params)
}

type CoachPeriodParams = { vista?: unknown; fecha?: unknown; semana?: unknown }

/** ?vista (semana | mes) y ?fecha (o ?semana) del navegador, validados; si no valen, la semana de hoy */
function parseCoachPeriod(params: CoachPeriodParams, now: Date, timeZone: string) {
  const today = toDateKey(now, timeZone)
  const { date } = parseAgendaParams({ fecha: params.fecha ?? params.semana }, today)
  const view: "semana" | "mes" = params.vista === "mes" ? "mes" : "semana"
  const range = agendaRange(view, date)
  // El mes se consulta con la cuadrícula entera, pero el resumen solo cuenta sus días
  const period = view === "mes" ? { from: startOfMonth(date), to: addDays(startOfMonth(date, 1), -1) } : range
  return { today, view, date, range, period }
}

/** Solo tras comprobar el área: `coachId` es el de la sesión (entrenador) o uno validado (administración) */
async function coachPeriodFor(coachId: string, params: CoachPeriodParams) {
  const now = new Date()
  const { period, ...rest } = parseCoachPeriod(params, now, await gymTimeZone())
  const rows = await agenda.listCoachSessionsBetween(getDb(), coachId, rest.range.from, rest.range.to)
  return { ...rest, sessions: rows, summary: summarizeCoachPeriod(rows, period.from, period.to, now) }
}

/** Clases del entrenador en un día; `date` ya validado por la página con `isDateKey` */
export async function getCoachDay(date: string) {
  const viewer = await requireArea("coach")
  const rows = await agenda.listCoachSessionsBetween(getDb(), viewer.userId, date, date)
  return { today: toDateKey(new Date(), await gymTimeZone()), sessions: rows }
}

export async function listLateCancellationsForAdmin() {
  await requireArea("admin")
  return agenda.listPendingLateCancellations(getDb())
}

/** El id de la reserva llega del navegador: se valida en la capa de datos. Queda anotado quién decidió */
export async function decideLateCancellation(bookingId: unknown, charge: boolean) {
  const viewer = await requireArea("admin")
  return agenda.decideLateCancellation(getDb(), viewer.userId, bookingId, charge)
}

// ── Detalle de sesión (F6, solo administración) ─────────────────────────────────────────────────────────
// Los ids (sesión, cliente, reserva) llegan del navegador: se validan en la capa de datos.

/** La sesión con asistentes, lista de espera y anulaciones tardías, o `null` si no existe */
export async function getSessionDetailForAdmin(sessionId: unknown) {
  await requireArea("admin")
  return sessionDetail.getSessionDetail(getDb(), sessionId)
}

/** Buscador de «Añadir cliente»: clientes activos sin plaza confirmada en la sesión */
export async function searchClientsForSession(sessionId: unknown, query: unknown) {
  await requireArea("admin")
  return sessionDetail.searchClientsForSession(getDb(), sessionId, query)
}

/** Añadir a mano, saltándose cupo, ventana y aforo. Queda anotado qué administrador lo hizo */
export async function addClientToSession(sessionId: unknown, userId: unknown) {
  const viewer = await requireArea("admin")
  return sessionDetail.addClientToSession(getTxDb(), viewer.userId, sessionId, userId)
}

/** Quitar a un cliente de la sesión sin descontar la clase */
export async function removeBookingFromSession(bookingId: unknown) {
  await requireArea("admin")
  const promotions: Promotion[] = []
  const result = await sessionDetail.removeBookingFromSession(getTxDb(), bookingId, new Date(), promotions)
  await notifyPromotions(promotions)
  return result
}

export async function setBookingAttendance(bookingId: unknown, attendance: sessionDetail.Attendance) {
  await requireArea("admin")
  return sessionDetail.setAttendance(getDb(), bookingId, attendance)
}

// ── «Entrenadores» de administración (F7): solo consulta ────────────────────────────────────────────────

/** Cada entrenador activo con sus clases impartidas, programadas y canceladas en la semana o el mes */
export async function getCoachesOverview(params: CoachPeriodParams) {
  await requireArea("admin")
  const now = new Date()
  const { period, ...rest } = parseCoachPeriod(params, now, await gymTimeZone())
  const db = getDb()
  const [coaches, rows] = await Promise.all([schedule.listCoaches(db), agenda.listSessionsBetween(db, period.from, period.to, now)])
  return { ...rest, coaches: summarizeCoaches(coaches, rows, period.from, period.to, now) }
}

const coachIdSchema = z.uuid()

/** El calendario y el resumen de un entrenador, o `null` si el id no es de un entrenador activo */
export async function getCoachPeriodForAdmin(coachId: unknown, params: CoachPeriodParams) {
  await requireArea("admin")
  const id = coachIdSchema.safeParse(coachId)
  if (!id.success) return null
  const coach = await schedule.getCoach(getDb(), id.data)
  if (!coach) return null
  return { coach, ...(await coachPeriodFor(coach.userId, params)) }
}

// ── Detalle de sesión del entrenador (F7): solo las sesiones que imparte; una ajena es inexistente ─────────

/** Asistentes y lista de espera de una sesión suya, o `null`. Las anulaciones tardías las decide administración */
export async function getSessionDetailForCoach(sessionId: unknown) {
  const viewer = await requireArea("coach")
  const detail = await sessionDetail.getSessionDetail(getDb(), sessionId, new Date(), viewer.userId)
  return detail && { ...detail, lateCancellations: [] }
}

export async function setBookingAttendanceForCoach(bookingId: unknown, attendance: sessionDetail.Attendance) {
  const viewer = await requireArea("coach")
  return sessionDetail.setAttendance(getDb(), bookingId, attendance, new Date(), viewer.userId)
}

// ── Sesión individual del entrenador (F7): él mismo como entrenador y un cliente con clases en su tarifa ────

export async function listIndividualClassTypesForCoach() {
  await requireArea("coach")
  return individualSessions.listIndividualClassTypes(getDb())
}

/** Buscador de cliente del diálogo: clientes activos por nombre */
export async function searchClientsForCoach(query: unknown) {
  await requireArea("coach")
  return individualSessions.searchActiveClients(getDb(), query)
}

/** `input` ya validado con Zod en la acción; el entrenador sale de la sesión verificada */
export async function createIndividualSession(input: IndividualSessionInput) {
  const viewer = await requireArea("coach")
  return individualSessions.createIndividualSession(getTxDb(), viewer.userId, input)
}

// ── Incidencias (F9, administración) ────────────────────────────────────────────────────────────────────
// Los ids llegan del navegador: se validan en la capa de datos. El estado y el límite llegan por la URL.

const incidentLimitSchema = z.coerce
  .number()
  .int()
  .min(INCIDENT_PAGE_SIZE)
  .max(INCIDENT_MAX_LIMIT)
  .catch(INCIDENT_PAGE_SIZE)

export async function listIncidentsForAdmin(status: IncidentStatus, limit?: unknown) {
  await requireArea("admin")
  return incidents.listIncidents(getDb(), status, { limit: incidentLimitSchema.parse(limit) })
}

export async function countIncidentsForAdmin() {
  await requireArea("admin")
  return incidents.countIncidentsByStatus(getDb())
}

/** La incidencia con su cliente, sesión y autor, o `null` */
export async function getIncidentForAdmin(id: unknown) {
  await requireArea("admin")
  const db = getDb()
  const incident = await incidents.getIncident(db, id)
  if (!incident) return null
  const settings = await bookingData.getBookingSettings(db)
  return { incident, timeZone: settings.timeZone }
}

export async function searchClientsForIncident(query: unknown) {
  await requireArea("admin")
  return incidents.searchClientsForIncident(getDb(), query)
}

/** `input` ya validado con Zod en la acción; quien la abre sale de la sesión verificada */
export async function createIncidentForAdmin(input: NewIncidentInput) {
  const viewer = await requireArea("admin")
  return incidents.createIncident(getDb(), viewer.userId, input)
}

export async function updateIncidentForAdmin(id: unknown, input: IncidentInput) {
  await requireArea("admin")
  return incidents.updateIncident(getDb(), id, input)
}

export async function setIncidentStatusForAdmin(id: unknown, status: IncidentStatus) {
  await requireArea("admin")
  return incidents.setIncidentStatus(getDb(), id, status)
}

const sessionIdSchema = z.uuid()

/** Incidencias de una sesión (su detalle de administración) */
export async function listSessionIncidentsForAdmin(sessionId: unknown) {
  await requireArea("admin")
  const id = sessionIdSchema.safeParse(sessionId)
  return id.success ? incidents.listSessionIncidents(getDb(), id.data) : []
}

// ── Incidencias del entrenador (F9): solo las que ha abierto; una ajena es inexistente ───────────────────

export async function listIncidentsForCoach(status: IncidentStatus, limit?: unknown) {
  const viewer = await requireArea("coach")
  return incidents.listIncidents(getDb(), status, { limit: incidentLimitSchema.parse(limit), createdBy: viewer.userId })
}

export async function countIncidentsForCoach() {
  const viewer = await requireArea("coach")
  return incidents.countIncidentsByStatus(getDb(), { createdBy: viewer.userId })
}

export async function getIncidentForCoach(id: unknown) {
  const viewer = await requireArea("coach")
  const db = getDb()
  const incident = await incidents.getIncident(db, id, { createdBy: viewer.userId })
  if (!incident) return null
  const settings = await bookingData.getBookingSettings(db)
  return { incident, timeZone: settings.timeZone }
}

/** Las suyas de una sesión (su detalle de entrenador) */
export async function listSessionIncidentsForCoach(sessionId: unknown) {
  const viewer = await requireArea("coach")
  const id = sessionIdSchema.safeParse(sessionId)
  return id.success ? incidents.listSessionIncidents(getDb(), id.data, { createdBy: viewer.userId }) : []
}

/** Solo en sus sesiones y con clientes apuntados a ellas (lo comprueba la capa de datos) */
export async function createIncidentForCoach(input: NewIncidentInput) {
  const viewer = await requireArea("coach")
  return incidents.createIncident(getDb(), viewer.userId, input, { coachId: viewer.userId })
}
