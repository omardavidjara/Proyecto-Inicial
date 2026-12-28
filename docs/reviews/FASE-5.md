# Revisión de cierre · Fase 5 (Funcionalidades)

Fecha: 2026-12-29 · Estado: **cerrada**. La app ya hace todo lo que pide el SPEC para clientes, entrenadores y
administración: registro y altas, tipos de clase, horario, tarifas, reservas con lista de espera, agenda y anulaciones
tardías, entrenadores y asistencia, clientes, incidencias, avisos push y, con F11, gestión de roles y ajustes del
gimnasio desde la propia app.

## 1. Qué se entrega

| Entregable | Dónde |
|---|---|
| F1 · Registro con código por correo, alta pendiente y aprobación, perfil con foto, baja y eliminar cuenta | `app/(auth)`, `/pendiente`, `/perfil` |
| F2 · Tipos de clase (grupal e individual, aforo, color) | `/admin/tipos-clase` |
| F3 · Horario semanal, generación de sesiones (cron) y sesiones sueltas | `/admin/horario`, `/api/cron/generate-sessions` |
| F4 · Tarifas y asignación a clientes | `/admin/tarifas` |
| F5 · Calendario y reservas del cliente (reservar, cambiar, anular, lista de espera) | `(client)/calendario`, `lib/booking.ts`, `lib/data/bookings.ts` |
| F6 · Agenda del administrador y anulaciones tardías | `/admin/agenda`, `/admin/anulaciones` |
| F7 · Entrenadores: su semana, asistentes, asistencia y sesión individual | `/entrenador`, `/admin/entrenadores` |
| F8 · Gestión de clientes (lista, búsqueda, ficha) | `/admin/clientes` |
| F9 · Incidencias | `/admin/incidencias`, `/entrenador/incidencias` |
| F10 · Avisos generales y notificaciones push (alta aprobada, plaza conseguida, sesión cancelada, recordatorio) | `/admin/avisos`, `/api/cron/reminders`, `lib/push.ts` |
| F11 · Equipo (roles y marca de entrenador, solo desarrollador) | `/admin/equipo`, `lib/data/team.ts` (PR #80 y #82) |
| F11 · Ajustes (reglas de reserva para administración; nombre y zona horaria solo para el desarrollador) | `/admin/ajustes`, `lib/data/settings.ts` (PR #83) |
| «Hoy» según la zona horaria de los ajustes y recordatorio según `reminder_minutes` | `lib/dal.ts`, `lib/data/notices.ts` |
| Pantalla «Instalar la app», mejoras de diseño y cabecera de marca | `/instalar`, `components/app-shell` |

## 2. Verificaciones

### Tests y compilación
- `npm run check` en `main` tras fusionar F11: lint, tipos y **768 tests** en verde, 76 archivos (135 al cerrar la
  Fase 4). Nuevos de F11: validación de ajustes y roles, capa de datos sobre Postgres real (PGlite), permisos en la DAL
  (un administrador no cambia roles ni la zona; nadie cambia el suyo; un `developer` no se toca), pantallas de Equipo y
  Ajustes y «hoy» en otra zona horaria.
- `npm run build` correcto (incluye `/admin/equipo` y `/admin/ajustes`). `npm run db:check`: «Everything's fine»
  (F11 no añade migraciones).
- No se ha repetido `npm ci` desde cero en este cierre (tarda unos 20 minutos en este PC); la CI lo hace en cada PR.

### De extremo a extremo
- Producción (https://athlosapp.vercel.app), sin sesión: `/admin/equipo` y `/admin/ajustes` responden 307 a `/login`
  (existen y están protegidas).
- **Sin probar todavía con sesión en producción**: Más → Equipo y Más → Ajustes con la cuenta de desarrollador (en las
  previews no se puede entrar con Google; por eso se fusionó antes de probar, con los cambios sin migración y los
  valores actuales iguales a los de antes). Ver §4.
- Las pruebas de F1–F10 en previews y producción están en cada entrada de `docs/ROADMAP.md` y en las auditorías de
  `docs/reviews/`.

### Seguridad
- `npm audit --omit=dev --audit-level=high`: sin avisos altos ni críticos (quedan 4 moderados de `drizzle-kit`, herramienta
  de desarrollo, sin arreglo sin salto de versión mayor).
- Sin archivos `.env*` versionados ni claves, URLs de base de datos o tokens en el repositorio ni en su historial
  (búsqueda por patrones en el árbol de trabajo y en el historial).
- F11 mantiene las reglas: toda comprobación en la DAL (`requireDeveloper` / `requireArea("admin")`), entradas validadas
  con Zod en el servidor, una cuenta ajena o no permitida responde igual que una inexistente, y no hay datos
  personales ni proveedores nuevos (`/privacidad` no cambia).

## 3. Problemas encontrados y corregidos en esta fase

| # | Gravedad | Problema | Corrección |
|---|---|---|---|
| 1 | Media | La ventana de reserva se desplazaba 1 h en la semana del cambio de hora (bloques de 24 h) | `fix/booking-window-dst`: se suman días de calendario en la zona del gimnasio |
| 2 | Media | Una falta («Faltó») seguía gastando clase tras quitar al cliente de la sesión | Arreglo antes de F7: la cuenta de clases usadas mira el estado de la reserva y quitar reinicia la asistencia |
| 3 | Media | GitHub Actions solo lanzaba el recordatorio ~2 veces al día, y se perderían avisos | cron-job.org cada 30 min (verificado por base de datos), `CRON_SECRET` nuevo |
| 4 | Media | El recordatorio usaba un 120 fijo y no el ajuste `reminder_minutes` | F11: `dueReminders` lee los ajustes (0 = sin recordatorio) |
| 5 | Baja | «Hoy» del entrenador y de administración usaba la zona por defecto (AUDITORIA-2026-10-17 #1) | F11: `parseCoachPeriod`, `getCoachDay`, `getAdminToday`, `getAdminAgenda`, `getMyPlanSummary` usan la zona de `gym_settings`; el resto, en §4 |
| 6 | Alta (CI) | `npm audit` de producción con avisos altos (`vite`, `parse5`, `semver`, `domutils`) bloqueaba la CI | PR #76 y #81: `npm audit fix` y `overrides.domutils` 4.1.2 (la cadena de la interfaz de Neon Auth no se usa) |
| 7 | Media | Al fusionar PR encadenadas con `--delete-branch`, GitHub cerró la siguiente en vez de redirigirla | Se reabrió y se fusionó la última (contenía todos los commits); en adelante: fusionar de la más nueva a la más antigua o rebasar cada una |

Además, las cuatro auditorías rápidas (2026-10-08, 10-12, 10-14 y 10-17) no encontraron críticos; sus pendientes están
repartidos en el ROADMAP.

## 4. Pendientes que heredan otras fases

| Pendiente | Fase |
|---|---|
| Pasar a la zona de los ajustes los `toDateKey(new Date())` que quedan (`app/admin/anulaciones`, `app/admin/clientes`, `app/admin/horario`, `lib/data/clients.ts`, `lib/data/plans.ts`) | 6 |
| [T] Probar en producción con la cuenta de desarrollador: Más → Equipo (cambiar el rol de una cuenta de prueba y devolverlo) y Más → Ajustes (guardar las reglas y comprobar que se mantienen) | 6 |
| [T] Dar rol de administrador a las cuentas que faltan cuando se registren (`db:set-role` o, ahora, `/admin/equipo`) | 7 |
| [J] Entrenador sustituto en una clase ya empezada: decidir si Horario deja cambiar solo el entrenador una vez empezada | 9 |
| [T] Probar en una preview el flujo «cambiar reserva» (la cuenta del usuario no tiene tarifa: crearla en la preview) | 7 |
| [T] Probar `/instalar` y los avisos push en un iPhone | 7 |
| [T] Crear en producción el tipo de clase «Individual» para poder usar la sesión individual | 7 |
| Quitar `overrides.domutils` (y los de `better-auth`) al actualizar `@neondatabase/auth` | 9 |
| Datos legales del centro (razón social, NIF/CIF, dirección, correo de privacidad) en `lib/legal.ts` y contratos de encargado del tratamiento | 7 (ya en el ROADMAP) |
