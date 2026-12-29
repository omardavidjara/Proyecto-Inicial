# Arquitectura · Athlos App

> Basada en `docs/SPEC.md`. Estado: **aprobado** el 2026-10-02 (cierre de la Fase 1).

## 1. Visión general

```
Navegador / App Capacitor
        │  (HTML + RSC, Server Actions)
        ▼
Next.js 16 en Vercel ── proxy.ts (solo redirecciones optimistas por cookie)
        │
        ├─ Server Components  → lib/dal (verifica sesión + rol) → db (Drizzle)
        ├─ Server Actions     → Zod → lib/dal → db
        └─ Route Handlers     → /api/cron/* (Vercel Cron), /api/auth/* (Neon Auth)
                                         │
                                         ▼
                              Neon Postgres
                              ├─ esquema neon_auth  (lo gestiona Neon Auth)
                              └─ esquema public     (tablas de la app, Drizzle)
```

- **Neon Auth** (Better Auth gestionado) guarda usuarios y sesiones en `neon_auth` (`neon_auth.user`, etc.). No se toca a mano.
- Las tablas de la app viven en `public`, se definen en `db/schema.ts` y se migran con drizzle-kit.
- **Toda** lectura/escritura pasa por el servidor. El cliente nunca recibe `DATABASE_URL`.
- Hora: se guarda en `timestamptz` (UTC) y se muestra en la zona del gimnasio (`gym_settings.timezone`).

## 2. Enlace usuarios ↔ datos

- `profiles.user_id` = `neon_auth.user.id` (clave primaria de `profiles`). **Sin FK declarada** hacia `neon_auth`: ese esquema lo gestiona Neon y, al eliminar una cuenta, el perfil debe quedar anonimizado (no borrado) para conservar el historial. La integridad la garantiza la app: el perfil solo se crea a partir de una sesión verificada.
- `profiles` se crea en el **primer inicio de sesión** (estado `pending`, rol `client`) si no existe.
- El **rol y el estado viven en `profiles`**, no en Neon Auth: así los cambia la app con sus propias reglas.
- Todas las demás tablas que pertenecen a una persona referencian `profiles.user_id`.
- El rol `developer` se asigna a mano una sola vez (semilla con migración/script), nunca desde la UI.
- **Eliminar cuenta** (hecho en F1): en una transacción el perfil pasa a `status = inactive`, `deleted_at = now()` y se vacían `full_name` ("Usuario eliminado"), `phone` y `avatar_url`; sus reservas futuras se anulan y sus `push_devices` se borran (`lib/data/account.ts`). Después se borra el archivo de la foto y el usuario de Neon Auth con su API (`lib/neon-admin.ts`; `NEON_API_KEY` es una clave de organización limitada al proyecto, con `NEON_PROJECT_ID` y `NEON_AUTH_BRANCH_ID`, **solo en Production** de Vercel: las previews copian la base de datos con los mismos ids). Repetible si Neon falla. El desarrollador no puede eliminarse desde la app.
- Las FK de las tablas de la app hacia `profiles` son `on delete restrict`: un perfil nunca se borra físicamente.

> Verificado en la Fase 3 (2026-10-04): `neon_auth.user.id` es `uuid`, así que `profiles.user_id` y todas las columnas que lo referencian también son `uuid`.

## 3. Tablas (`public`)

Convenciones: `id uuid` (default `gen_random_uuid()`), `created_at`/`updated_at timestamptz`, nombres en inglés y `snake_case`.

### `profiles`
| columna | tipo | notas |
|---|---|---|
| user_id | uuid PK, = neon_auth.user.id (sin FK, ver §2) | |
| full_name | text | |
| phone | text null | único entre cuentas (`profiles_phone_uq`, parcial: ignora nulos); formato único `normalizePhone` (`+34…`) |
| avatar_url | text null | foto de perfil (almacenamiento: ver §11) |
| role | enum `developer \| admin \| coach \| client` | default `client` |
| is_coach | boolean | default `false`. `true` en todo `coach`; un `admin`/`developer` con `true` también imparte clases |
| status | enum `pending \| active \| inactive` | default `pending` |
| approved_at, deactivated_at, deleted_at | timestamptz null | `deleted_at` = cuenta eliminada y anonimizada |

Restricción `check`: `role = 'coach'` implica `is_coach = true`; `role = 'client'` implica `is_coach = false`.

### `gym_settings` (una sola fila)
| columna | tipo | default |
|---|---|---|
| id | smallint PK = 1 | |
| name | text | |
| timezone | text | `Europe/Madrid` |
| booking_window_days | int | 7 |
| cancel_deadline_minutes | int | 120 |
| reminder_minutes | int | 120 |

`name` y `timezone` solo los cambia el desarrollador; el resto, también el administrador (F11: `/admin/ajustes`, `lib/data/settings.ts`). `reminder_minutes` fija la antelación del recordatorio push (0 = sin recordatorio). Roles: `/admin/equipo` (`lib/data/team.ts`); nadie cambia su propio rol y un `developer` no se toca desde la app.

### `class_types`
id, name, kind enum `group | individual`, duration_minutes, default_capacity, color, is_active. `color` es uno de la paleta (`CLASS_COLORS` de `lib/sessions.ts`), una individual tiene `default_capacity = 1` y `name` es único sin distinguir mayúsculas (`lower(name)`). No se borra un tipo que usan el horario o las sesiones (FK `restrict`): se desactiva.

### `schedule_slots` (plantilla semanal)
id, class_type_id → class_types, weekday (0 = lunes … 6), start_time (`time`, hora local del gimnasio), duration_minutes, capacity, coach_id → profiles null, valid_from `date`, valid_to `date null`, is_active.

### `sessions`
| columna | tipo | notas |
|---|---|---|
| id | uuid PK | |
| class_type_id | FK → class_types | |
| slot_id | FK → schedule_slots null | null = sesión suelta |
| slot_date | date null | fecha de la ocurrencia de la plantilla que originó la sesión (no cambia aunque se mueva) |
| is_customized | boolean | default `false`; `true` si se editó a mano → los cambios de plantilla ya no la tocan |
| starts_at, ends_at | timestamptz | |
| capacity | int | |
| coach_id | FK → profiles null | |
| status | enum `scheduled \| cancelled` | |
| cancel_reason | text null | |

Único `(slot_id, slot_date)` para que generar sesiones desde la plantilla sea idempotente, aunque una sesión se haya movido de hora o cancelado (si se usara `starts_at`, mover una sesión haría que el generador la volviera a crear).

Generación (F3, `lib/data/schedule.ts`): al guardar una franja y cada día con el cron se crean las sesiones de hoy a 27 días después, solo las que aún no han empezado. La hora local se pasa a UTC en Postgres con la zona de `gym_settings` (Europe/Madrid si no hay fila), así que los cambios de hora salen bien. Una sesión **intacta** es futura, de la plantilla, programada, sin `is_customized` y sin ninguna reserva: al editar, desactivar o eliminar una franja, sus sesiones intactas se borran y se vuelven a generar; las demás no se tocan y se ajustan desde la agenda. Una franja solo se elimina si no le queda ninguna otra sesión (la FK `restrict` lo impide); si no, se desactiva.

Próximas sesiones (F3, `/admin/horario?vista=sesiones`): sesiones sueltas (`slot_id` null), mover y cambiar entrenador o aforo, y cancelar. Solo se cambian sesiones programadas que aún no han empezado, y nunca a una hora pasada. Editar bloquea la sesión (`FOR UPDATE`), no deja bajar el aforo de las reservas confirmadas (una individual sigue con 1), conserva el tipo y marca `is_customized` si algo cambia. Cancelar es definitivo: guarda `cancel_reason` y anula las reservas vivas (confirmadas y en espera) sin descontar; la ocurrencia no se regenera. Al subir el aforo se promueve la lista de espera (F5). Pendiente para F10: avisar por push de la cancelación (hoy el diálogo pide avisar a mano).

`coach_id` (aquí y en `schedule_slots`) debe ser un perfil con `is_coach = true`: lo valida la capa de datos (no se puede expresar con una FK).

### `bookings`
| columna | tipo | notas |
|---|---|---|
| id | uuid PK | |
| session_id | FK → sessions | |
| user_id | FK → profiles | |
| status | enum `confirmed \| waitlisted \| cancelled \| late_cancelled` | |
| attendance | enum `pending \| attended \| no_show` | default `pending` |
| created_by | FK → profiles | el propio cliente, un admin o el entrenador de una sesión individual |
| waitlisted_at | timestamptz null | orden de la lista de espera |
| cancelled_at | timestamptz null | |
| late_cancel_charged | boolean null | solo en `late_cancelled`: `null` = pendiente de decidir, `true` = se descuenta, `false` = no |
| late_cancel_decided_by | FK → profiles null | administrador que decidió |

Único parcial `(session_id, user_id) where status in ('confirmed','waitlisted')`: un cliente no puede tener dos reservas vivas en la misma sesión.

### `plans` (tarifas)
id, name, period enum `week | month | unlimited`, classes_per_period int null, is_active. Nombre único sin distinguir mayúsculas (`plans_name_uq` sobre `lower(name)`). Solo se borra si nunca se ha asignado (FK `restrict` desde `memberships`); si no, se desactiva.

### `memberships` (tarifa asignada a un cliente)
id, user_id → profiles, plan_id → plans, starts_on `date`, ends_on `date null`. La vigente es la que cubre la fecha de la sesión. Historial completo. No puede haber dos tarifas solapadas para el mismo cliente: restricción de exclusión `exclude using gist (user_id with =, daterange(starts_on, ends_on, '[]') with &&)` (extensión `btree_gist`).

### `incidents`
id, title, description, priority enum `low | medium | high`, status enum `open | in_progress | closed`, user_id → profiles null (cliente afectado), session_id → sessions null, created_by → profiles, assigned_to → profiles null, closed_at.

### `announcements`
id, title, body, created_by → profiles, published_at.

### `push_devices`
id, user_id → profiles, platform enum `web | android | ios`, token text único, p256dh text null, auth text null, last_seen_at. En Web Push `token` es la dirección (endpoint) del servicio de push y `p256dh`/`auth` las claves de cifrado, obligatorias si `platform = web` (migración 0006). La dirección es única: si otra cuenta entra en el mismo navegador, el dispositivo pasa a ella; al cerrar sesión se borra.

### `notifications` (registro de envíos, evita duplicados)
id, user_id, kind enum `reminder | waitlist_promoted | session_cancelled | account_approved | announcement`, ref_id uuid null (la reserva en `reminder`, `waitlist_promoted` y `session_cancelled`; el aviso en `announcement`), sent_at. Único `(user_id, kind, ref_id)`.

### `login_attempts` (límite de intentos de inicio de sesión)
key text PK (HMAC-SHA256 con `NEON_AUTH_COOKIE_SECRET` de `login-email:<correo>` o `login-ip:<ip>`: no guarda correos ni IP), failures int > 0, window_started_at. Índice en `window_started_at` para borrar lo caducado. Neon Auth no recibe la IP del cliente cuando el login pasa por una Server Action, así que su límite no distingue personas: este sí (`lib/data/login-attempts.ts`). 5 fallos por correo o 20 por IP en 15 min bloquean el intento sin llamar a Neon Auth; entrar bien borra los del correo; las filas se borran a las 24 h. Si la consulta falla, se deja pasar el intento y se avisa a Sentry.

### Relaciones
```
neon_auth.user 1─1 profiles 1─* bookings *─1 sessions *─1 class_types
                    │  1─* memberships *─1 plans          │ *─1 schedule_slots *─1 class_types
                    │  1─* incidents (user / created_by / assigned_to)
                    │  1─* push_devices
                    └─ coach_id en sessions y schedule_slots (perfil con is_coach = true)
```

## 4. Reglas de negocio en el servidor

Todas en `lib/booking.ts` (funciones puras testeables) + una transacción en la capa de datos.

Hecho en F5 (PR 1): reglas en `lib/booking.ts` y transacciones en `lib/data/bookings.ts` (`bookSession`, `cancelBooking`, `changeBooking`, `promoteWaitlist`). Orden de bloqueos siempre **sesiones (por id) → perfil**, también en la baja y al eliminar la cuenta (`lockFutureSessionsOf` antes de tocar el perfil), para que dos operaciones no se bloqueen entre sí. El perfil se bloquea al comprobar la tarifa: dos reservas a la vez del mismo cliente no superan su cupo. Cambiar de sesión solo a una con plaza libre (no se cambia una plaza por la lista de espera). Entrar en la lista de espera exige tarifa y clases libres, aunque no gaste clase. El aviso de «plaza conseguida» llega con F10.

**Reservar** (transacción):
1. `SELECT … FROM sessions WHERE id = $1 FOR UPDATE` (bloquea la sesión → no hay sobreventa con reservas simultáneas).
2. Comprobar: perfil `active`, sesión `scheduled`, `now()` dentro de la ventana (`starts_at - booking_window_days` … `starts_at`), sin reserva viva previa.
3. Comprobar tarifa: debe existir una `membership` vigente en la fecha de la sesión; si el plan no es `unlimited`, las reservas `confirmed` (también las que tienen `attendance = no_show`) y `late_cancelled` con `late_cancel_charged = true` del periodo (semana de lunes a domingo o mes natural, calculados en la zona horaria del gimnasio) deben ser < `classes_per_period`.
4. Si hay plaza → `confirmed`; si no → `waitlisted` (sin consumir cupo).

**Anular**: si faltan ≥ `cancel_deadline_minutes` → `cancelled`; si no → `late_cancelled` con `late_cancel_charged = null` (pendiente). Un administrador decide después `true`/`false`; mientras sea `null` no descuenta. Después, **promover** de la lista de espera (misma transacción): el primer `waitlisted` por `waitlisted_at` cuya tarifa lo permita pasa a `confirmed` → notificación.

**Modificar** = anular + reservar la nueva sesión en una sola transacción; si la nueva falla, no se anula la antigua.

**Cancelar sesión** (admin): sesión `cancelled`, reservas vivas `cancelled` (sin consumir), notificación a afectados.

**Ampliar aforo** (admin): tras subir `capacity`, se promueve la lista de espera como al anular.

**Lista de espera caducada**: una reserva `waitlisted` de una sesión ya empezada se trata como caducada (no se muestra ni cuenta); no hace falta ningún proceso que la cambie.

**Baja de cliente** o **eliminación de cuenta**: sus reservas futuras pasan a `cancelled` (sin descontar) y se promueve la lista de espera de cada sesión afectada.

**Detalle de sesión** (admin, F6 PR 3, `lib/data/session-detail.ts`): **añadir a mano** bloquea la sesión y después el perfil (cliente activo, rol `client`); se salta cupo, ventana y aforo, también en sesiones pasadas; si el cliente estaba en la lista de espera, su reserva pasa a `confirmed`; si no, se inserta con `created_by` = admin. **Quitar** deja la reserva viva en `cancelled` (nunca `late_cancelled`: no descuenta) y, si era confirmada, promueve la lista de espera (solo en sesiones futuras). **Asistencia**: solo reservas `confirmed` de sesiones programadas que ya han empezado. En una sesión cancelada no se cambia nada.

**Decidir anulación tardía** (admin): fija `late_cancel_charged` y `late_cancel_decided_by`. Si se descuenta y el cliente ya superaba su cupo del periodo, no se anula nada: solo cuenta para la próxima comprobación. Hecho en F6 (PR 1, `lib/data/agenda.ts`): solo se decide una vez (la actualización exige `late_cancel_charged is null`; si otra persona se adelantó, se avisa y se recarga la lista). `/admin/anulaciones` muestra las 100 más antiguas sin paginar; «Hoy», las 5 primeras y el total.

Los administradores pueden forzar una reserva (saltar aforo/cupo/ventana); queda `created_by` = admin. Un admin o desarrollador que reserva **para sí** también necesita tarifa vigente salvo que fuerce la reserva.

Un **entrenador** puede crear una sesión individual (`class_types.kind = individual`, aforo 1) con él mismo como `coach_id` y reservarla para un cliente activo (`createIndividualSession` en `lib/data/individual-sessions.ts`: una transacción crea la sesión suelta y la reserva confirmada con `created_by` = el entrenador; duración del tipo, solo a horas futuras, sin ventana de reserva; exige tarifa vigente y clases libres como al reservar, y la reserva gasta clase); solo puede anular reservas de sesiones que imparte.

> Driver: las transacciones interactivas necesitan el `Pool` (WebSocket) de `@neondatabase/serverless`, no el driver HTTP. Se usa el Pool para escrituras con transacción y HTTP para lecturas simples.

## 5. Rutas (App Router)

Grupos de rutas para separar layouts por rol (los paréntesis no forman parte de la URL). UI en español, carpetas con la URL que verá el usuario.

```
app/
  (auth)/login                     Inicio de sesión
  (auth)/registro                  Registro
  (auth)/confirmar-correo          Código de 6 cifras para confirmar el correo ?correo= (tras registrarse o al entrar sin confirmar)
  (auth)/pendiente                 Alta pendiente de aprobación
  (auth)/completar-perfil          Primera entrada: nombre y apellidos y teléfono obligatorios antes de seguir
  (client)/inicio                  Inicio del cliente
  (client)/calendario              Calendario
  (client)/calendario/[sessionId]  Detalle de sesión
  (client)/reservas                Mis reservas
  (client)/avisos                  Avisos
  (cuenta)/perfil                  Perfil (fuera de (client): también para cuentas pendientes y de baja; con cuenta activa
                                   lleva la navegación del cliente y un entrenador va a entrenador/perfil)
  entrenador/                      Mi semana (cualquier perfil con is_coach) ?semana=AAAA-MM-DD (lunes)
  entrenador/dia/[date]            Clases que imparte ese día (AAAA-MM-DD)
  entrenador/sesiones/[sessionId]  Asistentes + marcar asistencia
  entrenador/incidencias           Incidencias que ha abierto (F9)
  entrenador/incidencias/[incidentId]  Detalle de solo lectura de una suya
  entrenador/perfil                Perfil (mismo componente que /perfil, con la navegación del entrenador)
  admin/                           Hoy
  admin/agenda                     ?vista=dia|semana|mes&fecha=AAAA-MM-DD (si no valen: Día de hoy)
  admin/sesiones/[sessionId]       Detalle de sesión
  admin/anulaciones                Anulaciones tardías pendientes de decidir
  admin/entrenadores               Entrenadores (F7): impartidas · programadas · canceladas de cada uno ?semana= o ?vista=mes&fecha=
  admin/entrenadores/[coachId]     Calendario y clases impartidas de un entrenador (mismos parámetros; solo consulta)
  admin/horario                    Horario (F3): plantilla semanal (crear, editar, activar/desactivar y eliminar franjas) y
                                   ?vista=sesiones: próximas sesiones (sueltas, mover, entrenador/aforo y cancelar)
  admin/tipos-clase                Crear, editar, activar/desactivar y eliminar tipos de clase
  admin/perfil                     Perfil (mismo componente que /perfil, con la navegación de administración)
  admin/clientes                   ?estado=pendiente|activo|baja&q=
  admin/clientes/[userId]
  admin/tarifas
  admin/incidencias                ?estado=
  admin/incidencias/[incidentId]
  admin/avisos                     Publicar y eliminar avisos generales
  entrenador/avisos                Avisos generales para quien solo es entrenador (no entra en la zona de cliente)
  admin/ajustes
  admin/equipo                     Solo desarrollador
  admin/mas                        Menú "Más" en móvil: horario, tipos de clase, tarifas, avisos, ajustes, vista cliente
  offline                          Página sin conexión (la guarda el service worker, public/sw.js)
  instalar                         Cómo instalar la PWA en Android e iPhone (pública, sin sesión)
  privacidad                       Política de privacidad (pública, sin sesión; RGPD y tiendas)
  aviso-legal                      Aviso legal y condiciones de uso (pública, sin sesión; LSSI)
  api/auth/[...path]               Neon Auth
  api/cron/generate-sessions       Diario (Vercel Cron, 3:00 UTC, vercel.json): crea sesiones de la plantilla (próximas 4 semanas)
  api/cron/reminders               Recordatorios de clase 2 h antes; la llama cron-job.org cada 30 min en horario del gimnasio, con un workflow de GitHub Actions de respaldo (ver §11)
```

- `/` redirige: sin sesión → `/login`; cliente → `/inicio`, entrenador → `/entrenador`, admin/desarrollador → `/admin` (si además es entrenador, "Hoy" y "Más" enlazan a "Mi semana"). Hasta la Fase 3, `/` es el índice del prototipo.
- **Vista cliente** para admins: simplemente pueden abrir las rutas de `(client)`; el layout de admin tiene un enlace "Vista cliente" y viceversa.
- Mutaciones: **Server Actions** (en `app/**/actions.ts`), cada una valida con Zod y llama a la capa de datos.
- `api/cron/*` exige la cabecera `Authorization: Bearer $CRON_SECRET` (comparación en tiempo constante en `lib/dal.ts`; sin `CRON_SECRET` configurado responde 401).

## 6. Permisos

Dos capas (según la guía de autenticación de Next 16):
1. **`proxy.ts`** — comprobación optimista con el middleware del SDK de Neon Auth (`@neondatabase/auth`): sin sesión → `/login`. Valida la cookie de sesión firmada con `NEON_AUTH_COOKIE_SECRET` **en local** (caché de 5 min, sin red); al caducar, pregunta una vez a Neon Auth y la renueva. También completa el regreso del login con Google (`neon_auth_session_verifier`). No consulta nuestras tablas. Las páginas públicas (`PUBLIC_PATHS` de `lib/roles.ts`) no pasan por él.
2. **Capa de datos `lib/dal.ts`** (la que de verdad protege): `getSessionUser()` y `getViewer()` (memorizadas con `cache`) verifican la sesión de Neon Auth, validan el usuario con Zod y cargan o crean el perfil; `requireViewer()` exige sesión y `requireArea("client" | "coach" | "admin")` exige además cuenta activa y permiso para la zona, y redirigen (`/login`, `/pendiente` o el inicio del rol). Las reglas son funciones puras en `lib/roles.ts`. Las consultas viven en `lib/data/*` y reciben el perfil de quien consulta (`Viewer`): toda consulta usa su `user_id`, nunca uno que llegue del navegador. Un `user_id` ajeno solo se acepta en acciones de administrador, o de entrenador sobre una sesión que imparte, y siempre se comprueba ese permiso en el servidor. Pedir un recurso ajeno devuelve lo mismo que si no existiera.

Los layouts de `(client)`, `entrenador/` y `admin/` llaman a `requireArea`; como un layout no se vuelve a ejecutar al navegar entre sus páginas, cada función de datos de la DAL vuelve a comprobar.

Sesión y cookies (decidido en la Fase 3):
- Cookies `__Secure-neon-auth.*`, `httpOnly`, `SameSite=Lax`, solo por HTTPS. Funcionan en `localhost` y en Vercel; **no** al probar desde el móvil por la IP de la red local (usar una *preview* de Vercel).
- Tras cerrar sesión, una copia robada de las cookies sigue valiendo hasta que caduca la caché (5 min). La baja o el cambio de rol se aplican al instante (la DAL lee `profiles` en cada petición). Revisar en la Fase 6 si se acorta `sessionDataTtl`.
- La pasarela `/api/auth/*` solo deja pasar lo que pide el navegador (`lib/auth-gateway.ts`: `POST sign-in/social` y `GET get-session`); el resto responde 404. Registro, confirmación del correo, cambio de contraseña o borrado de cuenta van por Server Actions que llaman a Neon Auth desde el servidor. La pasarela no cierra el registro por sí sola: el navegador ve la URL de Neon Auth (el login con Google pasa por ella).
- **Registro con correo (F1)**: Server Action `signUpWithEmail` (Zod; límite de intentos con su propio contador) → Neon Auth crea el usuario y envía un **código de 6 cifras** (con el servidor de correo compartido de Neon no se admite el enlace) → el perfil se crea en ese momento, pendiente y con el teléfono (el id viene de la respuesta de Neon Auth, no del navegador) → `/confirmar-correo` → `verifyEmailCode` confirma e **inicia la sesión** (`auto_sign_in_after_verification`) → `/` lleva a `/pendiente`. Un correo ya registrado recibe la misma respuesta que uno nuevo. Si alguien entra con la contraseña correcta sin haber confirmado, Neon Auth reenvía el código y el login lleva a `/confirmar-correo`. Configuración de Neon (Settings → Better Auth, o la API `auth/email_and_password`): registro activo, verificación obligatoria por OTP, envío al registrarse y al entrar sin confirmar.
- El rol `developer` (o cualquiera, en pruebas) se asigna con `npm run db:set-role -- <correo> <rol>` (`scripts/set-role.mts`), que también activa la cuenta. Con `--coach` / `--no-coach` pone o quita la marca de entrenador a un administrador o desarrollador (hasta que exista la pantalla de F11).

| Acción | client | coach | admin | developer |
|---|:-:|:-:|:-:|:-:|
| Ver calendario y plazas libres | ✔ | ✔ | ✔ | ✔ |
| Reservar / anular **para sí** | ✔ (activo) | — | ✔ | ✔ |
| Ver mis reservas | ✔ | — | ✔ | ✔ |
| Ver asistentes de una sesión | — | solo las suyas | ✔ | ✔ |
| Crear sesión individual y apuntar a un cliente | — | solo como su entrenador | ✔ | ✔ |
| Marcar asistencia | — | solo las suyas | ✔ | ✔ |
| Reservar / anular **para otro**, forzar plaza | — | — | ✔ | ✔ |
| Crear / cancelar sesiones, horario, tipos | — | — | ✔ | ✔ |
| Clientes: aprobar, baja, tarifa | — | — | ✔ | ✔ |
| Tarifas | — | — | ✔ | ✔ |
| Incidencias: crear | — | ✔ | ✔ | ✔ |
| Incidencias: ver / gestionar | — | las suyas | ✔ | ✔ |
| Avisos: leer | ✔ | ✔ | ✔ | ✔ |
| Avisos: publicar y eliminar | — | — | ✔ | ✔ |
| Ajustes: reglas de reserva | — | — | ✔ | ✔ |
| Ajustes técnicos: nombre, zona horaria | — | — | — | ✔ |
| Eliminar mi cuenta | ✔ | ✔ | ✔ | — |
| Decidir si una anulación tardía descuenta | — | — | ✔ | ✔ |
| Cambiar roles y marca de entrenador | — | — | — | ✔ |

La columna **coach** aplica a cualquier perfil con `is_coach = true` (también admins) para las sesiones donde es `coach_id`. Un entrenador que no es admin no ve datos de clientes fuera de las sesiones que imparte.

Usuario `pending` o `inactive`: solo `/pendiente` y `/perfil` (y `/completar-perfil`). Cualquier cuenta no dada de baja sin nombre y apellidos o teléfono válidos (`mustCompleteProfile` en `lib/roles.ts`, mismo Zod que el perfil) va primero a `/completar-perfil`: lo aplican `requireArea`, `/pendiente` y `/` (`homePathFor`).

## 7. Estructura de carpetas

```
app/            rutas (ver §5)
components/     UI (components/ui = shadcn)
db/schema.ts    esquema Drizzle
db/index.ts     cliente Drizzle (solo servidor: import 'server-only'): getDb() HTTP, getTxDb() Pool para transacciones
drizzle/        migraciones generadas (0000 extensiones y 0002 exclusión de memberships + fila de gym_settings son SQL a mano con --custom)
proxy.ts        comprobación optimista de sesión (Neon Auth)
lib/auth.ts     Neon Auth (servidor); lib/auth-client.ts en el navegador (solo login con Google)
lib/dal.ts      sesión, perfil, rol y consultas autorizadas
lib/roles.ts    reglas de acceso por rol y estado, rutas públicas (puras)
lib/data/       consultas que reciben el perfil de quien consulta (probadas con PGlite)
scripts/        set-role.mts (asignar rol) y vercel-ignore-build.sh
lib/booking.ts  reglas de reserva (puras)
lib/validation/ esquemas Zod
__tests__/      tests
```

## 8. Índices

Además de las PK y los únicos ya citados (en Postgres las FK **no** crean índice solas):

| Tabla | Índice | Para |
|---|---|---|
| sessions | `(starts_at)` | calendario y agenda por rango de fechas |
| sessions | `(coach_id, starts_at)` | "Mis clases" del entrenador |
| bookings | `(session_id, status)` | ocupación y asistentes de una sesión |
| bookings | `(session_id, waitlisted_at) where status = 'waitlisted'` | siguiente de la lista de espera |
| bookings | `(user_id, created_at desc)` | mis reservas / ficha de cliente |
| bookings | `(cancelled_at) where status = 'late_cancelled' and late_cancel_charged is null` | anulaciones tardías pendientes |
| memberships | `(user_id, starts_on desc)` | tarifa vigente |
| profiles | `(status, role)` | altas pendientes, filtros de clientes |
| profiles | `gin (full_name gin_trgm_ops)` (extensión `pg_trgm`) | búsqueda de clientes por nombre |
| incidents | `(status, created_at desc)` | lista de incidencias |
| incidents | `(user_id)`, `(session_id)` | incidencias en ficha de cliente / sesión |
| announcements | `(published_at desc)` | avisos |
| push_devices | `(user_id)` | envío de notificaciones |

El cupo de la tarifa se calcula con `bookings` unido a `sessions` por rango de `starts_at` del periodo; con los índices anteriores es una consulta acotada (un cliente tiene pocas reservas por mes). Si crece, se añade un índice `(user_id, status)`.

## 9. Paginación

| Lista | Estrategia |
|---|---|
| Calendario, agenda día/semana/mes, "Mis clases" | **Sin paginar**: se consulta un rango de fechas acotado (`fecha`, `vista`) |
| Clientes, incidencias, historial de reservas, avisos | **Por cursor** (keyset) sobre `(created_at, id)` o `(full_name, user_id)`, 20 por página, botón "Cargar más". Nada de `OFFSET` |
| Asistentes y lista de espera de una sesión | Sin paginar (limitado por el aforo) |

Los filtros y la página viven en la URL (`searchParams`), así se pueden compartir y el botón atrás funciona.

## 10. Reparto servidor / cliente

- **Por defecto, Server Components**: páginas y listas se renderizan en el servidor con datos de `lib/dal.ts`. No hay API REST interna ni `fetch` desde el navegador a la base de datos.
- **Client Components** (`'use client'`) solo para interacción: selector de día/semana del calendario, botones de reservar/anular (con `useOptimistic` y estado pendiente), formularios con validación inmediata, diálogos, menús, cambio de vista.
- Los Client Components reciben **DTOs** mínimos (solo los campos necesarios); nunca objetos completos de la base de datos ni datos de otros usuarios.
- **Mutaciones** → Server Actions → Zod → `lib/dal.ts` → `revalidatePath`/`refresh` de la ruta afectada.
- `db/` y `lib/dal.ts` importan `server-only` para que el build falle si alguien los usa desde el cliente.
- Tareas periódicas (generar sesiones, recordatorios) → Vercel Cron, nunca en el cliente.

## 11. Decisiones pendientes para fases posteriores

> Límites de los planes gratuitos y decisiones derivadas (región, ramas de Neon, copias, uso comercial): `docs/LIMITS.md`.

- **Tareas programadas**: el plan gratuito (Hobby) de Vercel solo permite cron **una vez al día** (±59 min). `generate-sessions` cabe; `reminders` (cada 15 min) necesita **Vercel Pro** o un programador externo que llame a la ruta con `CRON_SECRET`. Propuesta (LIMITS D2): programador externo solo en horario del gimnasio (para no mantener despierto el cómputo de Neon) y ruta idempotente por ventana de tiempo. **Confirmado el 2026-10-05: cron-job.org**; **cambiado el 2026-11-29 a solo GitHub Actions** (cada 30 min) por el cómputo de Neon; **el 2026-12-11 vuelve cron-job.org** (cada 30 min) con GitHub Actions de respaldo, porque GitHub descartaba la mayoría de ejecuciones (LIMITS D2).

- **Fotos de perfil** (hecho en F1): Vercel Blob, almacén «athlos-fotos» en fra1, acceso público con nombre aleatorio (`avatars/<user_id>/foto-<aleatorio>.webp`). El navegador la reduce (`lib/image-resize.ts`) y la sube directamente con un token que firma `app/api/avatar/upload` solo con sesión, solo en la carpeta propia y solo WebP/JPEG < 300 KB; la Server Action guarda la URL tras comprobar almacén y carpeta (`lib/avatar.ts`) y borra la anterior con `del()` (LIMITS D7).
- **Push** (F10): Web Push desde el service worker de la PWA (`public/sw.js`, eventos `push` y `notificationclick`) con la librería `web-push` y claves VAPID (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`), **distintas en Production y en Preview**: una preview, con la base copiada de producción, no puede avisar a los dispositivos reales. Sin las tres variables no se ofrece activar los avisos ni se envía nada. Solo se aceptan direcciones de los servicios de push de los navegadores (`lib/validation/push.ts`, evita que el servidor haga POST a una URL cualquiera). `sendNotices` (`lib/data/push.ts`) registra cada aviso en `notifications` antes de enviarlo (una sola vez por usuario, tipo y referencia; sin dispositivos no se registra) y borra los dispositivos que el servicio da por desaparecidos (404/410). La DAL envía con `after()`, cuando ya se ha respondido. FCM/APNs vía Capacitor solo si se retoma la Fase 8; la tabla sirve para ambos.
- **Sin conexión**: el service worker cachea "Mis reservas" (solo lectura) → Fase 2 (básico) y Fase 8. Al cerrar sesión o eliminar la cuenta se vacía la caché.
- **Textos legales**: `/privacidad` (RGPD arts. 13-14, LOPDGDD) y `/aviso-legal` (LSSI art. 10) ya existen, públicas y enlazadas desde login, registro, perfil y "Más". Los datos del titular viven en `lib/legal.ts` y están **pendientes hasta la Fase 7** (entre corchetes; las páginas muestran "Borrador" mientras falten). `proxy.ts` (Fase 3) debe dejarlas fuera de la protección por sesión. Si se añade un proveedor que trate datos personales (Sentry, Blob, push…), actualizar la lista de encargados de `/privacidad`. Las incidencias no deben contener datos de salud (RGPD art. 9). `/privacidad` afirma que los datos están en Fráncfort: depende de aplicar LIMITS D3 (Neon `aws-eu-central-1` y Vercel `fra1`) en la Fase 3; si cambia la región, cambiar el texto. Cualquier cambio de los textos legales actualiza `LEGAL.updatedAt`.

## 12. Historial de cambios

- 2026-11-07 · F10 PR 2: avisos generales. Migración 0007 (`profiles.announcements_seen_at`; sin valor cuenta `created_at`, para que una cuenta nueva no vea como no leídos los anteriores a ella). Se marcan como leídos desde el navegador al abrir la pantalla, no al pintarla: un prefetch no debe contar. `published_at` se guarda en milisegundos para que el cursor `(published_at, id)` no se salte filas. El push va a las cuentas `active`: `/avisos`, o `/entrenador/avisos` si el rol es `coach`.
- 2026-11-07 · Seguridad de dependencias: Next 16.4.5 (la 16.4.0 tenía dos críticas y una alta), zod 4.6.7 y `@vercel/blob` 2.8.2. `@neondatabase/auth` 0.5.0-beta trae `better-auth` 1.6.23, con una crítica (OAuth state como magic link) corregida en 1.7.7, y no hay versión del SDK que la corrija sin saltar a la 0.7.0-beta: `overrides` en `package.json` fuerza `better-auth` y `@better-auth/core` 1.7.18 y `zod` al de la raíz. Con esa versión el SDK deja `emailOtp` sin tipo: `app/(auth)/actions.ts` lo declara a mano. Al actualizar `@neondatabase/auth`, quitar los `overrides` y esa declaración, y comprobar login, registro y confirmación de correo. Los avisos restantes (bajos y moderados) son de herramientas de desarrollo o de `@neondatabase/auth-ui` y no bloquean la CI.
- 2026-10-17 · F10 PR 1: base de Web Push. Migración 0006 (`push_devices.p256dh`/`auth` con `check` para web). Activar o desactivar en «Perfil» (todos los roles) y en `/pendiente`; en iPhone sin instalar, enlace a `/instalar`. Primer aviso: «Alta aprobada» al aprobar una cuenta.
- 2026-10-16 · `/completar-perfil`: `Viewer` trae `phone`; `mustCompleteProfile` (puro) en `requireArea`, `/pendiente` y `homePathFor`; acción `completeProfile` (guarda con `updateProfile` y sigue a `homePathFor`). `fullNameSchema` exige al menos dos palabras (nombre y apellidos), también en el registro y el perfil. Sin cambios de esquema.
- 2026-10-16 · Ruta pública `instalar` (PWA): pasos de instalación y botón con `beforeinstallprompt`; detección pura en `lib/install.ts`, `useStandalone` en `components/pwa/`. Sin cambios de esquema.
- 2026-10-16 · F9 PR 2: incidencias del entrenador tras `requireArea("coach")` (`/entrenador/incidencias` y `/entrenador/incidencias/[incidentId]`, todo con `scope.createdBy`: una ajena es inexistente). `createIncident(…, { coachId })` exige que la sesión sea suya y que el cliente tenga una reserva (cualquier estado) en ella; sin sesión, no asocia cliente. Sección «Incidencias» en el detalle de sesión de administración (todas) y del entrenador (las suyas) con `listSessionIncidents`; `SessionDetail.attendees` trae `userId`. Formulario compartido en `components/incidents/`. Sin cambios de esquema.
- 2026-10-16 · F9 PR 1: incidencias de administración (`/admin/incidencias?estado=&limite=` y `/admin/incidencias/[incidentId]`) tras `requireArea("admin")`. Capa `lib/data/incidents.ts` (`listIncidents`, `countIncidentsByStatus`, `getIncident` y `listClientIncidents`, con `scope.createdBy` para el entrenador en la PR 2; `createIncident` comprueba que el cliente es un cliente no eliminado y que la sesión existe; `setIncidentStatus` guarda `closed_at` al cerrar y lo borra al reabrir). La paginación es «Ver más» con `?limite=` (como Clientes) en lugar de cursor. Las incidencias del cliente se ven en su ficha. Sin cambios de esquema.
- 2026-10-16 · F8 PR 2: ficha `/admin/clientes/[userId]` tras `requireArea("admin")` e id validado con `z.uuid()` (no cliente o eliminado = 404). `getClientProfileForAdmin` reúne `clients.getClient`, el correo (`clients.getAuthEmail`, solo lectura de `neon_auth.user`; si falla, sin correo), `getPlanSummary`, `listMemberships`, `listUpcomingBookings`, `listBookingHistory` y `summarizeClientActivity` (30 días). «Ver más» del historial con `loadClientHistoryAction` (`BookingHistory` recibe `load` y `sessionBase`). Sin cambios de esquema.
- 2026-10-16 · F7 PR 5: «Entrenadores» en administración (`/admin/entrenadores` y `/admin/entrenadores/[coachId]`), solo consulta tras `requireArea("admin")`. `AgendaSession` trae `coachId`; `getCoachesOverview` consulta el periodo una vez y agrupa con `summarizeCoaches` (`lib/coach-summary.ts`); `getCoachPeriodForAdmin` valida el id con `z.uuid()` y `schedule.getCoach` (entrenador activo; si no, 404). El calendario del entrenador pasa a `components/coach/coach-calendar.tsx`, compartido con «Mi semana». Sin cambios de esquema.
- 2026-10-15 · F7 PR 2: detalle `/entrenador/sesiones/[sessionId]` con datos reales: `getSessionDetail` y `setAttendance` aceptan `coachId` (sesión ajena = inexistente); DAL `getSessionDetailForCoach` (sin anulaciones tardías, que decide administración) y `setBookingAttendanceForCoach` tras `requireArea("coach")`; `AttendeeList` recibe la acción de asistencia y `canRemove`. Se borran `lib/prototype/`, `components/prototype-notice.tsx` y `components/coach/attendance-list.tsx`: ya no queda prototipo de datos. `db:set-role` admite `--coach` / `--no-coach` (argumentos en `scripts/set-role-args.mts`, con tests; `tsconfig` con `allowImportingTsExtensions` para importar `.mts` como lo hace Node).
- 2026-10-15 · F7 PR 1: «Mi semana» y «Mis clases del día» con datos reales: `listCoachSessionsBetween` (`lib/data/agenda.ts`, misma consulta que la agenda filtrada por `coach_id`) y `getCoachWeek`/`getCoachDay` en la DAL tras `requireArea("coach")`, con el id del entrenador sacado de la sesión. `isDateKey` ya no lanza con meses o días fuera de rango. Sin cambios de esquema.
- 2026-10-14 · Arreglo (AUDITORIA-2026-10-14 #1): una falta ya no cuenta para el cupo si después se quita al cliente. `countUsedClasses` solo cuenta `confirmed` (con o sin falta) y tardías descontadas; al quitar, la asistencia vuelve a `pending`. Sin cambios de esquema.
- 2026-10-14 · F6 PR 3: detalle `/admin/sesiones/[sessionId]` (`lib/data/session-detail.ts`, acciones en `app/admin/sesiones/[sessionId]/actions.ts`): asistentes con asistencia, lista de espera, anulaciones tardías, añadir (buscador por nombre con el índice trigram de `profiles.full_name`, 10 resultados) y quitar. Cada sesión de la agenda y de «Hoy» enlaza a su detalle. `lockSessions` se exporta desde `lib/data/bookings.ts` para mantener el orden de bloqueos. F7 reutilizará la lectura y la asistencia para el entrenador (solo sus sesiones). Sin cambios de esquema.
- 2026-10-14 · F6 PR 2: agenda `/admin/agenda` (día, semana y mes; el mes consulta la cuadrícula entera, hasta 42 días, en una sola consulta con `listSessionsBetween`). Los parámetros se validan en `lib/agenda.ts` (`parseAgendaParams`, años 2000–2099). «Hoy» comparte la tabla de sesiones (`components/admin/agenda.tsx`).
- 2026-10-05 · Inicio de sesión con Neon Auth (correo y contraseña, Google), `proxy.ts` con el middleware del SDK, `lib/dal.ts` con `requireViewer`/`requireArea`, reglas en `lib/roles.ts`, consultas en `lib/data/`, página `/pendiente` y script `set-role`. §6 actualizado.

- 2026-10-04 · `profiles.user_id` y sus referencias pasan de `text` a `uuid`, el tipo real de `neon_auth.user.id`.
- 2026-10-04 · Esquema en `db/schema.ts` y migraciones iniciales. Restricciones `check` añadidas además de las de §3: valores positivos (aforos, duraciones, ventana de reserva), rangos de fechas válidos, `weekday` 0–6, `ends_at > starts_at`, `slot_id` y `slot_date` juntos, `waitlisted_at` obligatorio en lista de espera, decisión de anulación tardía solo en `late_cancelled` y cupo de tarifa coherente con el periodo. `notifications` único con `NULLS NOT DISTINCT` (los avisos sin `ref_id` tampoco se duplican). Índices extra en FK sin índice (`class_type_id`, `coach_id` de la plantilla, `plan_id`).

- 2026-10-04 · Rutas públicas `privacidad` y `aviso-legal`; datos del titular en `lib/legal.ts`.
- 2026-10-04 · Inicio por rol: `(client)/inicio`, `entrenador/` como "Mi semana" (`?semana=`), `entrenador/dia/[date]`, `entrenador/incidencias` y `entrenador/perfil`; `/` lleva a `/login` sin sesión.
- 2026-10-02 · Versión inicial aprobada. Revisión final: sin FK a `neon_auth` y perfiles anonimizados (eliminación de cuenta), `slot_date` + `is_customized` para que mover sesiones no las duplique, `check` de rol/entrenador, tarifas sin solapes, reglas de baja / ampliar aforo / lista de espera caducada, permisos del entrenador en sesiones individuales, reparto de ajustes admin/desarrollador y límite de cron de Vercel Hobby.
