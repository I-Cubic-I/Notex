CREATE TABLE `attachments` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`device_id` text NOT NULL,
	`turn_id` text NOT NULL,
	`registration_key` text NOT NULL,
	`job_id` text,
	`channel_id` text NOT NULL,
	`thread_ts` text NOT NULL,
	`position` integer NOT NULL,
	`filename` text NOT NULL,
	`size` integer NOT NULL,
	`digest` text NOT NULL,
	`state` text NOT NULL,
	`file_id` text,
	`upload_url` text,
	`permalink` text,
	`slack_ts` text,
	`error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `attachment_position` ON `attachments` (`session_id`,`turn_id`,`position`);