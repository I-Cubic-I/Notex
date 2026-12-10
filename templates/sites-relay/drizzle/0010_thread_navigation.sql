CREATE TABLE `thread_navigation` (
	`session_id` text PRIMARY KEY NOT NULL,
	`latest_mention_ts` text,
	`latest_mention_key` text,
	`applied_key` text,
	`target_ts` text,
	`verified_at` integer DEFAULT 0 NOT NULL,
	`available_at` integer DEFAULT 0 NOT NULL,
	`updated_at` integer DEFAULT 0 NOT NULL,
	`lease_token` text,
	`lease_until` integer DEFAULT 0 NOT NULL,
	`error` text,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE no action
);
