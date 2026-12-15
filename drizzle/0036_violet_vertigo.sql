CREATE TABLE `monitor_checks` (
	`id` text PRIMARY KEY NOT NULL,
	`monitor_id` text NOT NULL,
	`chat_id` text,
	`trigger` text NOT NULL,
	`status` text NOT NULL,
	`skip_reason` text,
	`error` text,
	`outcome_reason` text,
	`no_outcome` integer DEFAULT false NOT NULL,
	`model_stats` text,
	`files_changed` text,
	`started_at` integer NOT NULL,
	`finished_at` integer
);
--> statement-breakpoint
CREATE INDEX `monitor_checks_monitor_idx` ON `monitor_checks` (`monitor_id`,`started_at`);--> statement-breakpoint
CREATE TABLE `monitor_proposals` (
	`id` text PRIMARY KEY NOT NULL,
	`monitor_id` text NOT NULL,
	`check_id` text NOT NULL,
	`changes` text NOT NULL,
	`reason` text NOT NULL,
	`base_revision` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`created_at` integer NOT NULL,
	`resolved_at` integer
);
--> statement-breakpoint
CREATE INDEX `monitor_proposals_monitor_idx` ON `monitor_proposals` (`monitor_id`);--> statement-breakpoint
CREATE TABLE `monitor_revisions` (
	`id` text PRIMARY KEY NOT NULL,
	`monitor_id` text NOT NULL,
	`revision` integer NOT NULL,
	`prompt` text NOT NULL,
	`cron_expression` text NOT NULL,
	`timezone` text NOT NULL,
	`status` text NOT NULL,
	`actor` text NOT NULL,
	`source` text NOT NULL,
	`reason` text,
	`check_id` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_monitor_revision` ON `monitor_revisions` (`monitor_id`,`revision`);--> statement-breakpoint
CREATE TABLE `monitors` (
	`id` text PRIMARY KEY NOT NULL,
	`chat_id` text NOT NULL,
	`title` text NOT NULL,
	`prompt` text NOT NULL,
	`cron_expression` text NOT NULL,
	`timezone` text NOT NULL,
	`chat_model` text NOT NULL,
	`system_model` text,
	`workspace_id` text,
	`status` text DEFAULT 'active' NOT NULL,
	`status_reason` text,
	`revision` integer DEFAULT 1 NOT NULL,
	`last_check_at` integer,
	`last_check_status` text,
	`last_check_error` text,
	`last_update_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `monitors_chat_unique` ON `monitors` (`chat_id`);--> statement-breakpoint
CREATE INDEX `monitors_workspace_idx` ON `monitors` (`workspace_id`);--> statement-breakpoint
ALTER TABLE `chats` ADD `monitor_id` text;--> statement-breakpoint
ALTER TABLE `chats` ADD `monitor_role` text;