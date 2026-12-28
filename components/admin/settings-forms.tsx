"use client"

import { useActionState, useEffect } from "react"
import { Loader2 } from "lucide-react"
import { toast } from "sonner"

import { saveBookingRulesAction, saveGymIdentityAction, type SettingsFormState } from "@/app/admin/ajustes/actions"
import { FieldError } from "@/components/admin/schedule-slot-form"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  BOOKING_WINDOW_DAYS_MAX,
  CANCEL_DEADLINE_MINUTES_MAX,
  GYM_NAME_MAX,
  REMINDER_MINUTES_MAX,
  type BookingRulesInput,
  type GymIdentityInput,
} from "@/lib/validation/settings"

function useSavedToast<T>(state: SettingsFormState<T>, message: string) {
  useEffect(() => {
    if (state.saved) toast.success(message)
  }, [state, message])
}

function Field({ id, label, hint, error, children }: { id: string; label: string; hint?: string; error?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && !error && <p className="text-sm text-muted-foreground">{hint}</p>}
      <FieldError id={`${id}-error`} message={error} />
    </div>
  )
}

function Submit({ pending }: { pending: boolean }) {
  return (
    <Button type="submit" disabled={pending} className="self-start">
      {pending && <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />}
      Guardar
    </Button>
  )
}

/** Reglas de reserva: administración y desarrollador */
export function BookingRulesForm({ initial }: { initial: BookingRulesInput }) {
  const [state, action, pending] = useActionState(saveBookingRulesAction, {} as SettingsFormState<BookingRulesInput>)
  useSavedToast(state, "Reglas guardadas")
  const errors = state.fieldErrors ?? {}
  const number = (name: keyof BookingRulesInput, max: number) => ({
    id: name,
    name,
    type: "text" as const,
    inputMode: "numeric" as const,
    maxLength: String(max).length,
    required: true,
    defaultValue: String(initial[name]),
    "aria-invalid": errors[name] ? true : undefined,
    "aria-describedby": errors[name] ? `${name}-error` : undefined,
    className: "h-11 max-w-40",
  })

  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      <Field id="bookingWindowDays" label="Días de antelación para reservar" hint={`De 1 a ${BOOKING_WINDOW_DAYS_MAX}. Las reservas de una clase se abren tantos días antes.`} error={errors.bookingWindowDays}>
        <Input {...number("bookingWindowDays", BOOKING_WINDOW_DAYS_MAX)} />
      </Field>
      <Field id="cancelDeadlineMinutes" label="Plazo para anular sin penalización (minutos)" hint="Hasta cuántos minutos antes de la clase se puede anular sin que descuente. 0 = hasta que empieza." error={errors.cancelDeadlineMinutes}>
        <Input {...number("cancelDeadlineMinutes", CANCEL_DEADLINE_MINUTES_MAX)} />
      </Field>
      <Field id="reminderMinutes" label="Recordatorio de clase (minutos antes)" hint="Cuántos minutos antes de la clase llega el aviso. 0 = sin recordatorio." error={errors.reminderMinutes}>
        <Input {...number("reminderMinutes", REMINDER_MINUTES_MAX)} />
      </Field>
      <Submit pending={pending} />
    </form>
  )
}

/** Nombre y zona horaria: solo el desarrollador */
export function GymIdentityForm({ initial }: { initial: GymIdentityInput }) {
  const [state, action, pending] = useActionState(saveGymIdentityAction, {} as SettingsFormState<GymIdentityInput>)
  useSavedToast(state, "Ajustes guardados")
  const errors = state.fieldErrors ?? {}

  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      <Field id="name" label="Nombre del gimnasio" error={errors.name}>
        <Input id="name" name="name" required maxLength={GYM_NAME_MAX} autoComplete="off" defaultValue={initial.name} className="h-11" aria-invalid={errors.name ? true : undefined} aria-describedby={errors.name ? "name-error" : undefined} />
      </Field>
      <Field id="timezone" label="Zona horaria" hint="Nombre IANA, por ejemplo Europe/Madrid o Atlantic/Canary. Decide qué día es «hoy» y a qué hora son las clases." error={errors.timezone}>
        <Input id="timezone" name="timezone" required maxLength={64} autoComplete="off" defaultValue={initial.timezone} className="h-11" aria-invalid={errors.timezone ? true : undefined} aria-describedby={errors.timezone ? "timezone-error" : undefined} />
      </Field>
      <Submit pending={pending} />
    </form>
  )
}
