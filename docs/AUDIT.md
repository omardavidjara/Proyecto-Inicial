# Auditoría de seguridad · Fase 6 (2026-12-29)

Revisión de solo lectura sobre `main` (tras la Fase 5). Método: lectura de `lib/dal.ts` (todas las funciones exportadas), `proxy.ts`, `next.config.ts`, rutas `app/api/*`, `public/sw.js`, `app/(auth)/actions.ts`, borrado de cuenta, `/privacidad` y `npm audit`. No se ha tocado producción.

## Resumen
Sin puntos críticos. 2 de gravedad media, 4 baja y 1 informativo. Los puntos 1 y 2 ya estaban en el ROADMAP.

## Hallazgos por gravedad

### Media
1. **Desarrollo y producción comparten base de datos.** `.env.local` apunta a producción, y con `NEON_API_KEY`/`NEON_PROJECT_ID`/`NEON_AUTH_BASE_URL` en local, «Eliminar mi cuenta» ejecutado en local borraría usuarios reales. Además obliga a mantener «Allow Localhost» en Neon Auth. → Rama de desarrollo de Neon y quitar las claves de administración del local.
2. **CSP sin control de scripts ni estilos.** La política actual (`frame-ancestors`, `base-uri`, `form-action`, `object-src`) frena clickjacking y plugins, pero no restringe `script-src`: un XSS futuro no lo frenaría la CSP. Hoy no se ha encontrado XSS (React escapa, no hay `dangerouslySetInnerHTML` en datos de usuario). → Valorar CSP con nonce en `proxy.ts` (cuesta: hace dinámicas todas las páginas) o, como mínimo, `script-src 'self' 'unsafe-inline'` + `connect-src`/`img-src` acotados; decidir en la corrección.

### Baja
3. **Falta `Permissions-Policy`.** No se desactivan cámara, micrófono ni geolocalización, que la app no usa. → Añadirla en `next.config.ts` (`camera=(), microphone=(), geolocation=()`).
4. **Dependencias de desarrollo con avisos (6 moderados, ninguno alto).** `esbuild` ≤0.24.2 vía `drizzle-kit` (solo servidor de desarrollo de esbuild) y `minimatch` vía `eslint`. No llegan a producción. `npm audit fix` arregla `minimatch`; `esbuild` exige una actualización mayor de `drizzle-kit` (rompe). → Aplicar `npm audit fix` y justificar `esbuild`.
5. **Alertas de Dependabot y actualizaciones de seguridad desactivadas** en GitHub (acción [T] del usuario).
6. **Código muerto con superficie de acceso:** `getBookingForViewer` (`lib/data/bookings.ts`) solo se usa en tests. Está bien filtrada, pero conviene borrarla o usarla.

### Informativo
7. **Zona horaria:** `toDateKey(new Date())` sin zona en `app/admin/anulaciones`, `app/admin/clientes`, `app/admin/horario`, `lib/data/clients.ts` y `lib/data/plans.ts`. No es de seguridad (puede desfasar un día cerca de medianoche si el servidor está en UTC).

## Lo que está bien (comprobado)
| Área | Resultado |
|---|---|
| Autorización | Las ~100 funciones exportadas de `lib/dal.ts` llaman a `requireViewer`/`requireArea`/`requireDeveloper`, salvo las del registro (el `userId` viene de Neon Auth, no del navegador) y los cron (secreto). Ninguna página ni acción importa `@/db`. |
| Datos de otros usuarios | Cliente: consultas por `viewer.userId`. Entrenador: sesiones, asistencias e incidencias filtradas por `viewer.userId` (`createdBy`/`coachId`). Prueba `__tests__/data-access.test.ts`. |
| Sesión | `proxy.ts` (optimista) + `getSessionUser` validado con Zod; la protección real está en el DAL. Pasarela `/api/auth` con lista blanca (solo `get-session` y `sign-in/social`). |
| Cron | `CRON_SECRET` comparado con `timingSafeEqual`; sin secreto configurado, siempre 401. |
| Límite de peticiones | Login, registro, verificación y subida de avatar, por correo e IP con HMAC (no se guardan en claro). |
| Subida de archivos | Token firmado solo con sesión, solo en la carpeta propia, WebP/JPEG, tamaño máximo, 5 min, con límite de subidas; `saveMyAvatar` vuelve a comprobar la URL. |
| Secretos | `.env*` ignorado (solo `.env.example` en Git); solo `NEXT_PUBLIC_` en el DSN de Sentry y el entorno (públicos por diseño). |
| Cabeceras | HSTS (Vercel), `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, CSP base, sin `X-Powered-By`; `sw.js` sin caché. |
| `/api/sentry-test` | Solo `developer` activo; el resto, 404. |
| Service worker | Solo guarda recursos estáticos con hash y `/offline`; nada con datos personales, así que no hay caché que vaciar al cerrar sesión. |
| Cierre de sesión | Quita el dispositivo push de esa cuenta y borra las cookies. |
| Borrado de cuenta | Anonimiza el perfil, borra dispositivos push y la foto de Blob y elimina el usuario en Neon Auth (el `developer` no puede borrarse). |
| `/privacidad` | Coincide con lo que hace la app: datos guardados, proveedores (Vercel, Neon, Sentry, Google, servicios push), conservación y eliminación. Los datos legales del centro siguen en borrador (Fase 7). |

## Pendiente de verificar fuera del código
- Cabeceras reales en producción (`curl -I https://athlosapp.vercel.app`) tras las correcciones 2 y 3.
- Que `CRON_SECRET` sigue igual en Vercel, GitHub y cron-job.org (rotado el 2026-12-11).
