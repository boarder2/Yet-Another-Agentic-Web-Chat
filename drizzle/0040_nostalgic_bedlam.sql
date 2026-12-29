CREATE TABLE `widgets` (
	`id` text PRIMARY KEY NOT NULL,
	`config` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`show_on_home` integer DEFAULT false NOT NULL,
	`show_on_dashboard` integer DEFAULT true NOT NULL,
	`layout` text NOT NULL,
	`home_layout` text,
	`content` text,
	`charts` text,
	`last_error` text,
	`last_updated_at` integer,
	`expires_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
