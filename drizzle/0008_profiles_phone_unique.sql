-- Mismo formato que normalizePhone (lib/validation/auth.ts): «00» como «+» y +34 a los 9 cifras españolas
UPDATE "profiles" SET "phone" = CASE
  WHEN "phone" ~ '^[6-9][0-9]{8}$' THEN '+34' || "phone"
  WHEN "phone" ~ '^00' THEN '+' || substr("phone", 3)
  ELSE "phone"
END
WHERE "phone" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "profiles_phone_uq" ON "profiles" USING btree ("phone") WHERE "profiles"."phone" is not null;