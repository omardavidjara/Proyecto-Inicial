import type { Metadata } from "next"
import { Search, UsersRound } from "lucide-react"

import { TeamMemberRow } from "@/components/admin/team-member"
import { Page } from "@/components/app-shell/app-shell"
import { EmptyState } from "@/components/empty-state"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { listTeam } from "@/lib/dal"
import { TEAM_PAGE_SIZE } from "@/lib/data/team"

export const metadata: Metadata = { title: "Equipo" }

// SPEC F11 (solo desarrollador): sin búsqueda, el personal; con `?q=`, cualquier cuenta activa por nombre, para subir de rol a un cliente
export default async function EquipoPage({ searchParams }: PageProps<"/admin/equipo">) {
  const { q } = await searchParams
  const query = typeof q === "string" ? q.trim().slice(0, 60) : ""
  const { members, viewerId } = await listTeam(query)

  return (
    <Page title="Equipo" backHref="/admin/mas">
      <form action="/admin/equipo" role="search" className="flex gap-2">
        <div className="relative flex-1">
          <Label htmlFor="team-search" className="sr-only">
            Buscar una cuenta por nombre
          </Label>
          <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input id="team-search" type="search" name="q" defaultValue={query} maxLength={60} placeholder="Buscar por nombre" className="h-11 pl-9" />
        </div>
        <Button type="submit" className="h-11">
          Buscar
        </Button>
      </form>
      <p className="text-sm text-muted-foreground">
        {query ? "Cuentas activas con ese nombre." : "Personal del gimnasio. Busca a un cliente por su nombre para darle otro rol."}
      </p>
      {members.length === 0 ? (
        <EmptyState icon={<UsersRound />} title="Sin resultados" description={query ? "Ninguna cuenta activa con ese nombre." : "Aún no hay personal."} />
      ) : (
        <ul className="divide-y overflow-hidden rounded-xl border bg-card">
          {members.map((member) => (
            <TeamMemberRow key={member.userId} member={member} isSelf={member.userId === viewerId} />
          ))}
        </ul>
      )}
      {members.length === TEAM_PAGE_SIZE && <p className="text-center text-sm text-muted-foreground">Mostrando las primeras {TEAM_PAGE_SIZE}. Afina la búsqueda.</p>}
    </Page>
  )
}
