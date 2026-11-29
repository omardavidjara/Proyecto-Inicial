// Recordatorios de clase 2 h antes (SPEC F10, LIMITS D2). Vercel Hobby solo permite cron diario, así que lo llama
// cron-job.org cada 15 min en horario del gimnasio (y un workflow de GitHub Actions de respaldo) con
// `Authorization: Bearer $CRON_SECRET`. Idempotente: cada reserva se recuerda una sola vez.
import { sendRemindersFromCron } from "@/lib/dal"

export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  const sent = await sendRemindersFromCron(request.headers.get("authorization"))
  if (sent === null) return Response.json({ error: "No autorizado" }, { status: 401 })
  return Response.json({ sent })
}
