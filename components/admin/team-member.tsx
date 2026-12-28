"use client"

import { useState, useTransition } from "react"
import { Loader2 } from "lucide-react"
import { toast } from "sonner"

import { changeRoleAction } from "@/app/admin/equipo/actions"
import { SELECT } from "@/components/admin/schedule-slot-form"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import type { Role } from "@/lib/roles"
import { TEAM_ROLES, type TeamRole } from "@/lib/validation/team"

export const ROLE_LABEL: Record<Role, string> = {
  developer: "Desarrollador",
  admin: "Administrador",
  coach: "Entrenador",
  client: "Cliente",
}

export type TeamMemberEntry = { userId: string; fullName: string; role: Role; isCoach: boolean }

/** Una cuenta del equipo con su rol. Desarrolladores y la cuenta propia no se pueden cambiar */
export function TeamMemberRow({ member, isSelf }: { member: TeamMemberEntry; isSelf: boolean }) {
  const editable = member.role !== "developer" && !isSelf
  return (
    <li className="flex min-h-16 items-center gap-3 px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">
          {member.fullName}
          {isSelf && <span className="font-normal text-muted-foreground"> (tú)</span>}
        </p>
        <div className="mt-1 flex flex-wrap gap-1.5">
          <Badge variant={member.role === "client" ? "outline" : "secondary"}>{ROLE_LABEL[member.role]}</Badge>
          {member.isCoach && member.role !== "coach" && <Badge variant="outline">Imparte clases</Badge>}
        </div>
      </div>
      {editable && <ChangeRoleDialog member={member} />}
    </li>
  )
}

function ChangeRoleDialog({ member }: { member: TeamMemberEntry }) {
  const [open, setOpen] = useState(false)
  const [role, setRole] = useState<TeamRole>(member.role === "developer" ? "client" : member.role)
  const [isCoach, setIsCoach] = useState(member.isCoach)
  const [pending, startTransition] = useTransition()

  function onOpenChange(next: boolean) {
    setOpen(next)
    if (next) {
      setRole(member.role === "developer" ? "client" : member.role)
      setIsCoach(member.isCoach)
    }
  }

  function save() {
    startTransition(async () => {
      const result = await changeRoleAction(member.userId, role, role === "admin" && isCoach)
      if (result.ok) {
        toast.success(`${result.message}: ${member.fullName}`)
        setOpen(false)
      } else toast.error(result.message)
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button variant="outline" aria-label={`Cambiar el rol de ${member.fullName}`}>
          Cambiar rol
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Rol de {member.fullName}</DialogTitle>
          <DialogDescription>
            El cambio se aplica al instante. Un administrador gestiona clientes, tarifas, horario y avisos; un entrenador
            solo ve las clases que imparte.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <Label htmlFor="team-role">Rol</Label>
          <select id="team-role" className={SELECT} value={role} onChange={(e) => setRole(e.target.value as TeamRole)}>
            {TEAM_ROLES.map((value) => (
              <option key={value} value={value}>
                {ROLE_LABEL[value]}
              </option>
            ))}
          </select>
        </div>
        {role === "admin" && (
          <label className="flex min-h-11 items-center gap-3 text-sm">
            <input type="checkbox" className="size-5 accent-primary" checked={isCoach} onChange={(e) => setIsCoach(e.target.checked)} />
            También imparte clases
          </label>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">Cancelar</Button>
          </DialogClose>
          <Button onClick={save} disabled={pending}>
            {pending && <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />}
            Guardar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
