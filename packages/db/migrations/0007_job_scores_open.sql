ALTER TABLE "job_scores" ADD COLUMN "open" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "job_scores" ADD COLUMN "first_seen_at" timestamp with time zone;--> statement-breakpoint
UPDATE "job_scores" sc SET "open" = (j."closed_at" IS NULL), "first_seen_at" = j."first_seen_at" FROM "jobs" j WHERE j."id" = sc."job_id";--> statement-breakpoint
CREATE OR REPLACE FUNCTION job_scores_copy_job() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SELECT j.closed_at IS NULL, j.first_seen_at INTO NEW.open, NEW.first_seen_at FROM jobs j WHERE j.id = NEW.job_id;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER job_scores_copy_job BEFORE INSERT ON "job_scores" FOR EACH ROW EXECUTE FUNCTION job_scores_copy_job();--> statement-breakpoint
CREATE OR REPLACE FUNCTION jobs_sync_job_scores() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE job_scores SET open = (NEW.closed_at IS NULL), first_seen_at = NEW.first_seen_at WHERE job_id = NEW.id;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER jobs_sync_job_scores AFTER UPDATE OF "closed_at", "first_seen_at" ON "jobs" FOR EACH ROW WHEN ((OLD."closed_at" IS NULL) IS DISTINCT FROM (NEW."closed_at" IS NULL) OR OLD."first_seen_at" IS DISTINCT FROM NEW."first_seen_at") EXECUTE FUNCTION jobs_sync_job_scores();--> statement-breakpoint
CREATE INDEX "job_scores_open_score_idx" ON "job_scores" USING btree ("user_id","score" DESC NULLS LAST,"first_seen_at" DESC NULLS LAST,"job_id" DESC NULLS LAST) WHERE "job_scores"."open";--> statement-breakpoint
CREATE INDEX "job_scores_open_recent_idx" ON "job_scores" USING btree ("user_id","first_seen_at" DESC NULLS LAST,"job_id" DESC NULLS LAST) WHERE "job_scores"."open";