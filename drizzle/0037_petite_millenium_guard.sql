ALTER TABLE `monitor_revisions` ADD `one_off_checks` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `monitors` ADD `one_off_checks` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `monitors` ADD `next_check_at` integer;--> statement-breakpoint
ALTER TABLE `monitors` ADD `next_check_reason` text;