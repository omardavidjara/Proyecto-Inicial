-- Mismo formato que normalizePhone (lib/validation/auth.ts): «00» como «+» y +34 a los 9 cifras españolas
UPDATE "profiles" SET "phone" = CASE
  WHEN "phone" ~ '^[6-9][0-9]{8}$' THEN '+34' || "phone"
  WHEN "phone" ~ '^00' THEN '+' || substr("phone", 3)
  ELSE "phone"
END
WHERE "phone" IS NOT NULL;--> statement-breakpoint
-- Repetidos: el número se queda en la cuenta más antigua; las demás lo dejan vacío
UPDATE "profiles" AS p SET "phone" = NULL
WHERE p."phone" IS NOT NULL AND EXISTS (
  SELECT 1 FROM "profiles" AS o
  WHERE o."phone" = p."phone" AND (o."created_at", o."user_id") < (p."created_at", p."user_id")
);--> statement-breakpoint
CREATE UNIQUE INDEX "profiles_phone_uq" ON "profiles" USING btree ("phone") WHERE "profiles"."phone" is not null;