CREATE TABLE `activities` (
	`session_id` text PRIMARY KEY NOT NULL,
	`registration_key` text NOT NULL,
	`turn_id` text,
	`source` text DEFAULT 'auto' NOT NULL,
	`job_id` text,
	`status` text DEFAULT '' NOT NULL,
	`sequence` integer NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`expires_at` integer NOT NULL,
	`sent_revision` integer DEFAULT 0 NOT NULL,
	`sent_at` integer DEFAULT 0 NOT NULL,
	`may_be_visible` integer DEFAULT 0 NOT NULL,
	`available_at` integer DEFAULT 0 NOT NULL,
	`lease_token` text,
	`lease_until` integer DEFAULT 0 NOT NULL,
	`error` text,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `sessions` ADD `registration_key` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `sessions` ADD `once_turn_id` text;