import type { Metadata } from "next"

import { BookingRulesForm, GymIdentityForm } from "@/components/admin/settings-forms"
import { Page } from "@/components/app-shell/app-shell"
import { getGymSettings, isDeveloperViewer } from "@/lib/dal"

export const metadata: Metadata = { title: "Ajustes" }

// SPEC F11: las reglas de reserva las ajusta administración; el nombre y la zona horaria, solo el desarrollador
export default async function AjustesPage() {
  const [settings, developer] = await Promise.all([getGymSettings(), isDeveloperViewer()])

  return (
    <Page title="Ajustes" backHref="/admin/mas">
      <section aria-labelledby="rules-title" className="flex flex-col gap-4 rounded-xl border bg-card p-4">
        <h2 id="rules-title" className="font-heading text-base font-medium">
          Reglas de reserva
        </h2>
        <BookingRulesForm initial={settings} />
      </section>
      <section aria-labelledby="identity-title" className="flex flex-col gap-4 rounded-xl border bg-card p-4">
        <h2 id="identity-title" className="font-heading text-base font-medium">
          El gimnasio
        </h2>
        {developer ? (
          <GymIdentityForm initial={settings} />
        ) : (
          <>
            <dl className="grid gap-3 text-sm">
              <div>
                <dt className="text-muted-foreground">Nombre</dt>
                <dd className="font-medium">{settings.name}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Zona horaria</dt>
                <dd className="font-medium">{settings.timezone}</dd>
              </div>
            </dl>
            <p className="text-sm text-muted-foreground">Solo el desarrollador puede cambiar el nombre y la zona horaria.</p>
          </>
        )}
      </section>
    </Page>
  )
}
