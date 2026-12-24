ALTER TABLE "fixes" ADD COLUMN "pr_url" text;--> statement-breakpoint
ALTER TABLE "fixes" ADD COLUMN "guidance" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "fixes" ADD COLUMN "verify" jsonb;--> statement-breakpoint
ALTER TABLE "fixes" ADD COLUMN "error" text;--> statement-breakpoint
ALTER TABLE "fixes" ADD COLUMN "tokens_used" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "fixes" ADD COLUMN "heartbeat_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "fixes" ADD COLUMN "created_by" uuid;--> statement-breakpoint
ALTER TABLE "fixes" ADD CONSTRAINT "fixes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "fixes_repo_idx" ON "fixes" USING btree ("repository_id","created_at");