CREATE TABLE `controls` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` text NOT NULL,
	`session_id` text,
	`device_id` text,
	`channel_id` text NOT NULL,
	`user_id` text NOT NULL,
	`thread_ts` text,
	`kind` text NOT NULL,
	`args` text NOT NULL,
	`state` text DEFAULT 'queued' NOT NULL,
	`claim_token` text,
	`result_text` text,
	`delivery_state` text DEFAULT 'pending' NOT NULL,
	`available_at` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `control_event` ON `controls` (`event_id`);--> statement-breakpoint
CREATE INDEX `control_device` ON `controls` (`device_id`,`state`);--> statement-breakpoint
CREATE INDEX `control_delivery` ON `controls` (`delivery_state`,`available_at`);