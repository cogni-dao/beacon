CREATE UNIQUE INDEX IF NOT EXISTS "agent_roles_live_account_unique" ON "agent_roles" USING btree ("principal_user_id","scope",coalesce("account_id", '')) WHERE "agent_roles"."revoked_at" IS NULL;--> statement-breakpoint
DROP INDEX IF EXISTS "agent_roles_live_unique";
