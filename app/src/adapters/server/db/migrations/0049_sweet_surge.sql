ALTER TABLE "link_transactions" DROP CONSTRAINT "link_transactions_provider_check";--> statement-breakpoint
-- Normalize only after proving that no two stored rows share a wallet key.
ALTER TABLE "user_bindings" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "user_bindings" WHERE provider = 'wallet'
    GROUP BY lower(external_id) HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'wallet bindings collide after lowercasing; resolve ownership manually';
  END IF;
END
$$;--> statement-breakpoint
UPDATE "user_bindings" SET external_id = lower(external_id)
  WHERE provider = 'wallet' AND external_id <> lower(external_id);--> statement-breakpoint
ALTER TABLE "user_bindings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "user_bindings_wallet_lower_unique" ON "user_bindings" USING btree ("provider",lower("external_id")) WHERE "user_bindings"."provider" = 'wallet';--> statement-breakpoint
ALTER TABLE "link_transactions" ADD CONSTRAINT "link_transactions_provider_check" CHECK ("link_transactions"."provider" IN ('github', 'discord', 'google', 'wallet'));
--> statement-breakpoint
-- Preserve preexisting agent user IDs. Exclude every durable human identity trace.
ALTER TABLE "users" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "user_bindings" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "user_profiles" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "identity_events" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "agent_principals" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
INSERT INTO "agent_principals" ("kind", "user_id")
SELECT 'external', u."id" FROM "users" u
WHERE u."wallet_address" IS NULL
  AND u."id" <> '00000000-0000-4000-a000-000000000001'
  AND NOT EXISTS (SELECT 1 FROM "user_bindings" b WHERE b."user_id" = u."id")
  AND NOT EXISTS (SELECT 1 FROM "user_profiles" p WHERE p."user_id" = u."id")
  AND NOT EXISTS (SELECT 1 FROM "identity_events" e WHERE e."user_id" = u."id")
ON CONFLICT ("user_id") DO NOTHING;--> statement-breakpoint
ALTER TABLE "agent_principals" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "identity_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "user_profiles" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "user_bindings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "users" FORCE ROW LEVEL SECURITY;
