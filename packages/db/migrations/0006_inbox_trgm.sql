CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
DROP INDEX IF EXISTS "jobs_score_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "jobs_open_score_idx";--> statement-breakpoint
CREATE INDEX "jobs_company_name_trgm_idx" ON "jobs" USING gin ("company_name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "jobs_city_trgm_idx" ON "jobs" USING gin ("city" gin_trgm_ops);