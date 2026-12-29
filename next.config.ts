import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";

// CSP de toda la web. Sin nonce (haría dinámicas todas las páginas, y eso pesa en el plan gratuito de Vercel):
// los scripts y estilos en línea de Next siguen permitidos ('unsafe-inline'), pero no se carga código de otros
// dominios, se acota adónde puede conectar la web y de dónde salen las imágenes, y no se puede incrustar la
// app (clickjacking), cambiar la base de las URL, enviar formularios fuera ni cargar plugins.
// - connect-src: Sentry (errores) y Vercel Blob (subida directa de la foto de perfil; blob: para reducirla).
// - img-src: la foto de perfil vive en Vercel Blob (data:/blob: para la vista previa).
// - 'unsafe-eval' solo en desarrollo (React lo usa para depurar).
const isDev = process.env.NODE_ENV !== "production";
const BASE_CSP = [
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://*.public.blob.vercel-storage.com",
  "font-src 'self' data:",
  `connect-src 'self' blob: https://*.sentry.io https://*.blob.vercel-storage.com https://vercel.com${isDev ? " ws:" : ""}`,
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

const nextConfig: NextConfig = {
  poweredByHeader: false, // no anunciar la tecnología del servidor
  // Fotos de perfil en Vercel Blob (se muestran sin optimizar: ya llegan reducidas a 512 px)
  images: { remotePatterns: [{ protocol: "https", hostname: "*.public.blob.vercel-storage.com", pathname: "/avatars/**" }] },
  // Solo en desarrollo: probar desde un móvil en la misma Wi-Fi (npm run dev -- -H 0.0.0.0)
  allowedDevOrigins: ["192.168.*.*"],
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Content-Security-Policy", value: BASE_CSP },
          // La app no usa cámara, micrófono ni ubicación: se desactivan por si entrara código ajeno
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
      {
        // El service worker nunca se cachea: cada visita comprueba si hay versión nueva
        source: "/sw.js",
        headers: [
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self'" },
        ],
      },
    ];
  },
};

// Sentry (lib/sentry.ts). Los mapas de código se suben solo si hay SENTRY_AUTH_TOKEN (Vercel, producción)
// y se borran tras subirlos: sin token no se generan, así nunca se publican.
export default withSentryConfig(nextConfig, {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: process.env.SENTRY_AUTH_TOKEN,
  sourcemaps: { disable: !process.env.SENTRY_AUTH_TOKEN },
  widenClientFileUpload: true,
  telemetry: false,
  silent: !process.env.CI,
});
