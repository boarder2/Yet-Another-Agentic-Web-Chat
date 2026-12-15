PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_workspace_files` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text,
	`chat_id` text,
	`name` text NOT NULL,
	`mime` text,
	`size` integer NOT NULL,
	`sha256` text NOT NULL,
	`auto_accept_edits` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_workspace_files`("id", "workspace_id", "chat_id", "name", "mime", "size", "sha256", "auto_accept_edits", "created_at", "updated_at") SELECT "id", "workspace_id", "chat_id", "name", "mime", "size", "sha256", "auto_accept_edits", "created_at", "updated_at" FROM `workspace_files`;--> statement-breakpoint
DROP TABLE `workspace_files`;--> statement-breakpoint
ALTER TABLE `__new_workspace_files` RENAME TO `workspace_files`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_workspace_file_name` ON `workspace_files` (`workspace_id`,`name`);--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_chat_file_name` ON `workspace_files` (`chat_id`,`name`);