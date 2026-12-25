ALTER TABLE "api_tokens" ADD COLUMN "can_start_scans" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "scans" ADD COLUMN "agent_name" text;--> statement-breakpoint
ALTER TABLE "scans" ADD COLUMN "agent_token_id" uuid;--> statement-breakpoint
ALTER TABLE "scans" ADD COLUMN "agent_review_id" uuid;--> statement-breakpoint
ALTER TABLE "scans" ADD CONSTRAINT "scans_agent_token_id_api_tokens_id_fk" FOREIGN KEY ("agent_token_id") REFERENCES "public"."api_tokens"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "scans_agent_review_idx" ON "scans" USING btree ("agent_review_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scans_agent_active_uq" ON "scans" USING btree ("agent_token_id","repository_id") WHERE "scans"."state" in ('queued', 'running');