CREATE TABLE "access_grants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" uuid NOT NULL,
	"team_id" uuid,
	"role" text NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"granted_by" uuid
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor" text NOT NULL,
	"team_id" uuid,
	"action" text NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "benchmark_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"benchmark_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"release" integer NOT NULL,
	"release_date" date,
	"source" text NOT NULL,
	"sha256" text NOT NULL,
	"rule_count" integer NOT NULL,
	"xccdf" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "benchmarks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"slug" text NOT NULL,
	"title" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "catalog_checks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"result" text NOT NULL,
	"detail" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "checklist_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"checklist_id" uuid NOT NULL,
	"group_id" text NOT NULL,
	"status" text DEFAULT 'not_reviewed' NOT NULL,
	"finding_details" text DEFAULT '' NOT NULL,
	"comments" text DEFAULT '' NOT NULL,
	"severity_override" text,
	"override_justification" text DEFAULT '' NOT NULL,
	"needs_decision" boolean DEFAULT false NOT NULL,
	"decision_reason" text DEFAULT '' NOT NULL,
	"needs_rereview" boolean DEFAULT false NOT NULL,
	"rereview_reason" text,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"reviewed_commit" text,
	"reviewed_version_id" uuid,
	"decided_manually" boolean DEFAULT false NOT NULL,
	"review_interval_days" integer,
	"review_due_at" timestamp with time zone,
	"opened_at" timestamp with time zone,
	"plan" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "checklists" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"repository_id" uuid NOT NULL,
	"benchmark_version_id" uuid NOT NULL,
	"state" text DEFAULT 'active' NOT NULL,
	"target" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"upgraded_from_id" uuid
);
--> statement-breakpoint
CREATE TABLE "code_hosts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"base_url" text NOT NULL,
	"auth_kind" text NOT NULL,
	"credentials_ciphertext" text,
	"token_expires_at" timestamp with time zone,
	"webhook_secret_ciphertext" text,
	"webhook_mode" text DEFAULT 'scheduled_check' NOT NULL,
	"oauth_client" text,
	"capabilities" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_tested_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "evidence" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"checklist_item_id" uuid,
	"proposal_id" uuid,
	"kind" text NOT NULL,
	"path" text,
	"start_line" integer,
	"end_line" integer,
	"commit_sha" text,
	"quote" text,
	"verified" boolean DEFAULT false NOT NULL,
	"url" text,
	"note" text,
	"file_name" text,
	"file_bytes" "bytea",
	"added_by" uuid
);
--> statement-breakpoint
CREATE TABLE "fixes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"repository_id" uuid NOT NULL,
	"group_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"title" text NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"base_sha" text NOT NULL,
	"branch" text,
	"changes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"state" text DEFAULT 'drafting' NOT NULL,
	"verify_scan_id" uuid,
	"pr_number" integer
);
--> statement-breakpoint
CREATE TABLE "group_mappings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"group_path" text NOT NULL,
	"team_id" uuid,
	"role" text NOT NULL,
	"managed_by_file" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "invitations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"login" text NOT NULL,
	"team_id" uuid NOT NULL,
	"role" text NOT NULL,
	"invited_by" uuid,
	"accepted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "item_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"checklist_item_id" uuid NOT NULL,
	"actor" text NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "linked_identities" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" uuid NOT NULL,
	"code_host_id" uuid NOT NULL,
	"external_login" text NOT NULL,
	"token_ciphertext" text,
	"expires_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "model_roles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"role" text NOT NULL,
	"provider_config_id" uuid NOT NULL,
	"model_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "proposals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"scan_id" uuid NOT NULL,
	"checklist_item_id" uuid NOT NULL,
	"status" text NOT NULL,
	"confidence" text NOT NULL,
	"rationale" text DEFAULT '' NOT NULL,
	"draft_finding_details" text DEFAULT '' NOT NULL,
	"regression" jsonb,
	"flags" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "provider_configs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"base_url" text,
	"key_ciphertext" text,
	"key_last4" text,
	"aws" jsonb,
	"capabilities" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_tested_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "report_snapshots" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"token" text NOT NULL,
	"team_id" uuid NOT NULL,
	"repository_id" uuid,
	"period" jsonb NOT NULL,
	"data" jsonb NOT NULL,
	"created_by" uuid
);
--> statement-breakpoint
CREATE TABLE "repositories" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"team_id" uuid NOT NULL,
	"code_host_id" uuid,
	"external_id" text DEFAULT '' NOT NULL,
	"full_path" text NOT NULL,
	"installation_id" integer,
	"default_branch" text DEFAULT 'main' NOT NULL,
	"scan_on_push" boolean DEFAULT false NOT NULL,
	"scan_on_pr" boolean DEFAULT false NOT NULL,
	"weekly_scan" boolean DEFAULT false NOT NULL,
	"record_in_repo" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rules" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"benchmark_version_id" uuid NOT NULL,
	"ordinal" integer DEFAULT 0 NOT NULL,
	"group_id" text NOT NULL,
	"rule_id" text NOT NULL,
	"stig_id" text NOT NULL,
	"severity" text NOT NULL,
	"title" text NOT NULL,
	"discussion" text NOT NULL,
	"check_text" text NOT NULL,
	"fix_text" text NOT NULL,
	"ccis" text[] DEFAULT '{}'::text[] NOT NULL,
	"legacy_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"content_hash" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scan_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"scan_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"worker" text DEFAULT '' NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scans" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"repository_id" uuid NOT NULL,
	"checklist_id" uuid NOT NULL,
	"ref" text NOT NULL,
	"commit_sha" text,
	"trigger" text DEFAULT 'manual' NOT NULL,
	"scope" jsonb DEFAULT '{"kind":"full"}'::jsonb NOT NULL,
	"depth" text DEFAULT 'standard' NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"phase" text,
	"counters" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"tokens_used" integer DEFAULT 0 NOT NULL,
	"token_budget" integer NOT NULL,
	"models" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"pack_hash" text,
	"profile_snapshot" jsonb,
	"error" text,
	"started_by" uuid,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"singleton" boolean DEFAULT true NOT NULL,
	"marking" jsonb DEFAULT '{"preset":"unclassified","position":"top"}'::jsonb NOT NULL,
	"session_idle_minutes" integer DEFAULT 15 NOT NULL,
	"exclusion_globs" text[] DEFAULT '{}'::text[] NOT NULL,
	"default_token_budget" integer DEFAULT 2000000 NOT NULL,
	"worker_count" integer DEFAULT 4 NOT NULL,
	"review_interval_days" integer DEFAULT 90,
	"poam_due_days" jsonb DEFAULT '{"high":30,"medium":90,"low":180}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "status_snapshots" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"checklist_id" uuid NOT NULL,
	"day" date NOT NULL,
	"counts" jsonb NOT NULL,
	"evidence_counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"overdue_reviews" integer DEFAULT 0 NOT NULL,
	"open_ages" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"scope_note" text
);
--> statement-breakpoint
CREATE TABLE "system_profiles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"repository_id" uuid NOT NULL,
	"facts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"edited_by" uuid
);
--> statement-breakpoint
CREATE TABLE "teams" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"archived_at" timestamp with time zone,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"monthly_token_limit" integer,
	"managed_by_file" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"subject" text NOT NULL,
	"login" text NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"email" text DEFAULT '' NOT NULL,
	"is_admin" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"theme" text DEFAULT 'system' NOT NULL,
	"last_seen_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_granted_by_users_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benchmark_versions" ADD CONSTRAINT "benchmark_versions_benchmark_id_benchmarks_id_fk" FOREIGN KEY ("benchmark_id") REFERENCES "public"."benchmarks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checklist_items" ADD CONSTRAINT "checklist_items_checklist_id_checklists_id_fk" FOREIGN KEY ("checklist_id") REFERENCES "public"."checklists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checklist_items" ADD CONSTRAINT "checklist_items_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checklists" ADD CONSTRAINT "checklists_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checklists" ADD CONSTRAINT "checklists_benchmark_version_id_benchmark_versions_id_fk" FOREIGN KEY ("benchmark_version_id") REFERENCES "public"."benchmark_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_checklist_item_id_checklist_items_id_fk" FOREIGN KEY ("checklist_item_id") REFERENCES "public"."checklist_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_proposal_id_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."proposals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixes" ADD CONSTRAINT "fixes_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_mappings" ADD CONSTRAINT "group_mappings_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_events" ADD CONSTRAINT "item_events_checklist_item_id_checklist_items_id_fk" FOREIGN KEY ("checklist_item_id") REFERENCES "public"."checklist_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "linked_identities" ADD CONSTRAINT "linked_identities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "linked_identities" ADD CONSTRAINT "linked_identities_code_host_id_code_hosts_id_fk" FOREIGN KEY ("code_host_id") REFERENCES "public"."code_hosts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_roles" ADD CONSTRAINT "model_roles_provider_config_id_provider_configs_id_fk" FOREIGN KEY ("provider_config_id") REFERENCES "public"."provider_configs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_scan_id_scans_id_fk" FOREIGN KEY ("scan_id") REFERENCES "public"."scans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_checklist_item_id_checklist_items_id_fk" FOREIGN KEY ("checklist_item_id") REFERENCES "public"."checklist_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_snapshots" ADD CONSTRAINT "report_snapshots_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_snapshots" ADD CONSTRAINT "report_snapshots_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_snapshots" ADD CONSTRAINT "report_snapshots_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_code_host_id_code_hosts_id_fk" FOREIGN KEY ("code_host_id") REFERENCES "public"."code_hosts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rules" ADD CONSTRAINT "rules_benchmark_version_id_benchmark_versions_id_fk" FOREIGN KEY ("benchmark_version_id") REFERENCES "public"."benchmark_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_events" ADD CONSTRAINT "scan_events_scan_id_scans_id_fk" FOREIGN KEY ("scan_id") REFERENCES "public"."scans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scans" ADD CONSTRAINT "scans_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scans" ADD CONSTRAINT "scans_checklist_id_checklists_id_fk" FOREIGN KEY ("checklist_id") REFERENCES "public"."checklists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scans" ADD CONSTRAINT "scans_started_by_users_id_fk" FOREIGN KEY ("started_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_snapshots" ADD CONSTRAINT "status_snapshots_checklist_id_checklists_id_fk" FOREIGN KEY ("checklist_id") REFERENCES "public"."checklists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_profiles" ADD CONSTRAINT "system_profiles_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_profiles" ADD CONSTRAINT "system_profiles_edited_by_users_id_fk" FOREIGN KEY ("edited_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "access_grants_user_idx" ON "access_grants" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "audit_log_at_idx" ON "audit_log" USING btree ("at");--> statement-breakpoint
CREATE UNIQUE INDEX "benchmark_versions_uq" ON "benchmark_versions" USING btree ("benchmark_id","version","release");--> statement-breakpoint
CREATE INDEX "benchmark_versions_sha_idx" ON "benchmark_versions" USING btree ("sha256");--> statement-breakpoint
CREATE UNIQUE INDEX "benchmarks_slug_uq" ON "benchmarks" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "checklist_items_uq" ON "checklist_items" USING btree ("checklist_id","group_id");--> statement-breakpoint
CREATE INDEX "checklists_repo_idx" ON "checklists" USING btree ("repository_id");--> statement-breakpoint
CREATE INDEX "evidence_item_idx" ON "evidence" USING btree ("checklist_item_id");--> statement-breakpoint
CREATE INDEX "evidence_proposal_idx" ON "evidence" USING btree ("proposal_id");--> statement-breakpoint
CREATE INDEX "group_mappings_group_idx" ON "group_mappings" USING btree ("group_path");--> statement-breakpoint
CREATE INDEX "item_events_item_idx" ON "item_events" USING btree ("checklist_item_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "linked_identities_uq" ON "linked_identities" USING btree ("user_id","code_host_id");--> statement-breakpoint
CREATE UNIQUE INDEX "model_roles_role_uq" ON "model_roles" USING btree ("role");--> statement-breakpoint
CREATE INDEX "proposals_item_idx" ON "proposals" USING btree ("checklist_item_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "report_snapshots_token_uq" ON "report_snapshots" USING btree ("token");--> statement-breakpoint
CREATE INDEX "repositories_team_idx" ON "repositories" USING btree ("team_id");--> statement-breakpoint
CREATE UNIQUE INDEX "rules_version_group_uq" ON "rules" USING btree ("benchmark_version_id","group_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scan_events_uq" ON "scan_events" USING btree ("scan_id","seq");--> statement-breakpoint
CREATE INDEX "scans_repo_idx" ON "scans" USING btree ("repository_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "settings_singleton_uq" ON "settings" USING btree ("singleton");--> statement-breakpoint
CREATE UNIQUE INDEX "status_snapshots_uq" ON "status_snapshots" USING btree ("checklist_id","day");--> statement-breakpoint
CREATE UNIQUE INDEX "system_profiles_repo_uq" ON "system_profiles" USING btree ("repository_id");--> statement-breakpoint
CREATE UNIQUE INDEX "teams_slug_uq" ON "teams" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "users_subject_uq" ON "users" USING btree ("subject");