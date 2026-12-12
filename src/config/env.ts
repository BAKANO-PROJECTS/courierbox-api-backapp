import "dotenv/config";
import { frontendConfig } from "./frontend";
import { z } from "zod";

const schema = z.object({
  PORT: z.coerce.number().int().positive().default(8101),
  NODE_ENV: z.preprocess(
    (val) => (typeof val === "string" ? val.trim() : val),
    z.enum(["development", "production", "test"])
  ).default("development"),
  FRONTEND_ORIGIN: z
    .string()
    .default("http://localhost:5173")
    .transform((s) => s.split(",").map((v) => v.trim()).filter(Boolean)),

  COURIER_URL: z
    .string()
    .url()
    .default("https://courierbox.sistemaml.info/index.php?accesscheck=%2Fjc_home.php"),
  COURIER_USER: z.string().min(1, "COURIER_USER is required"),
  COURIER_PASS: z.string().min(1, "COURIER_PASS is required"),
  SCRAPER_TIMEOUT_MS: z.coerce.number().int().positive().default(60000),
  CACHE_TTL_SECONDS: z.coerce.number().int().nonnegative().default(60),

  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(30),

  DB_URI: z.string().url("DB_URI must be a valid URL"),
  JWT_SECRET: z.string().min(10, "JWT_SECRET is required"),
  ADMIN_EMAIL: z.string().email(),
  ADMIN_PASSWORD: z.string().min(1),
  SUPERADMIN_EMAIL: z.string().email().default("ougarte@courierboxlogistics.com"),
  /** La asistente de gerencia: destinataria por defecto de su resumen diario. */
  ASISTENTE_EMAIL: z.string().email().default("asistente@courierboxlogistics.com"),
  SUPERADMIN_PASSWORD: z.string().min(1).default("123456789"),
  PAYPHONE_STORE_ID: z.string().min(1),
  PAYPHONE_TOKEN: z.string().min(1),
  // Courier Box no longer runs a CRM. The GHL metrics screen and its API client
  // were removed; this stays optional only for the legacy outbound webhooks
  // below, which no-op when their URLs are unset.
  GHL_ACCESS_TOKEN: z.string().default(""),

  // --- CourierBridge Hub ---
  GHL_WEBHOOK_INVOICE_URL: z.string().default(""),
  GHL_WEBHOOK_COMPRA_URL: z.string().default(""),
  // Courier Box's own WhatsApp line. There is no CRM or WhatsApp API here: the
  // backend composes the message and builds a wa.me link to this number.
  COURIER_WHATSAPP_NUMBER: z.string().default("13478248937"),
  // La API real vive bajo /sistema/api/v1 y autentica con `Authorization: <API_KEY>`
  // (sin Bearer); el token es el del punto de venta (`pos`) que firma cada documento.
  CONTIFICO_API_URL: z.string().default("https://api.contifico.com/sistema/api/v1"),
  CONTIFICO_API_KEY: z.string().default(""),
  CONTIFICO_TOKEN: z.string().default(""),
  CONTIFICO_PUNTO_EMISION: z.string().default("001"),
  CONTIFICO_ESTABLECIMIENTO: z.string().default("001"),
  // Códigos de producto en el catálogo de Contifico de Courier Box. El flete es
  // el servicio con IVA que ya usan a mano; el arancel se refactura como
  // reembolso de impuestos, sin IVA.
  CONTIFICO_PRODUCTO_FLETE: z.string().default("CATB01"),
  CONTIFICO_PRODUCTO_ARANCEL: z.string().default("REEMB"),
  // Factura libre (servicios, ítems y seguro): los detalles de Contifico no
  // llevan texto propio, cada línea necesita un producto del catálogo, y la
  // descripción escrita por el counter viaja en la descripción del documento.
  // Por defecto reutiliza el servicio de courier; crear un producto "SERVICIOS
  // VARIOS" (tipo servicio) en Contifico y poner aquí su código para que el
  // RIDE lo nombre aparte.
  CONTIFICO_PRODUCTO_SERVICIO: z.string().default("CATB01"),
  STORAGE_BASE_URL: z.string().default("/uploads"),

  // --- Cloudinary ---
  CLOUDINARY_CLOUD_NAME: z.string().default(""),
  CLOUDINARY_API_KEY: z.string().default(""),
  CLOUDINARY_API_SECRET: z.string().default(""),

  // --- Resend Email ---
  RESEND_API_KEY: z.string().default(""),
  EMAIL_FROM: z.string().email().default("courierboxlogistics@bakano.ec"),

  // --- Tareas programadas de Vercel (firma de las llamadas) ---
  CRON_SECRET: z.string().default(""),
  /** Dónde vive el módulo de gerencia (enlace del correo de cobros). */
  GERENCIA_URL: z.string().url().default("https://gerenciacourierbox.vercel.app"),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  const errors = parsed.error.flatten().fieldErrors;
  console.error("[env] invalid configuration:", errors);
  // En serverless evitamos process.exit (mata el cold start sin log claro).
  // Lanzamos para que aparezca en los logs de la plataforma.
  throw new Error(
    `Invalid environment configuration: ${JSON.stringify(errors)}`
  );
}

// FRONTEND_ORIGIN en Vercel es la lista histórica de permisos CORS.
export const env = { ...parsed.data, ...frontendConfig(parsed.data.FRONTEND_ORIGIN) };
export type Env = typeof env;
