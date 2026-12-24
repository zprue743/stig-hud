ALTER TABLE "repositories" ADD COLUMN "last_seen_head" text;--> statement-breakpoint
ALTER TABLE "scans" ADD COLUMN "change_request_number" integer;