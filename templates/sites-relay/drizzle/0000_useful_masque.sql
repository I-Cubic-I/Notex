CREATE TABLE `completions` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`turn_id` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `completion_dedupe` ON `completions` (`session_id`,`turn_id`);--> statement-breakpoint
CREATE TABLE `deliveries` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`kind` text NOT NULL,
	`text` text NOT NULL,
	`state` text DEFAULT 'pending' NOT NULL,
	`slack_ts` text,
	`created_at` integer NOT NULL,
	`available_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`error` text,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `delivery_queue` ON `deliveries` (`state`,`available_at`);--> statement-breakpoint
CREATE TABLE `devices` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`token_hash` text,
	`pairing_hash` text,
	`pairing_expires` integer,
	`created_at` integer NOT NULL,
	`last_seen` integer,
	`revoked` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `device_token` ON `devices` (`token_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `device_pairing` ON `devices` (`pairing_hash`);--> statement-breakpoint
CREATE TABLE `jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` text NOT NULL,
	`session_id` text NOT NULL,
	`device_id` text NOT NULL,
	`state` text DEFAULT 'queued' NOT NULL,
	`prompt` text NOT NULL,
	`claim_token` text,
	`turn_id` text,
	`error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `event_dedupe` ON `jobs` (`event_id`);--> statement-breakpoint
CREATE INDEX `device_jobs` ON `jobs` (`device_id`,`state`);--> statement-breakpoint
CREATE UNIQUE INDEX `one_active_job_per_session` ON `jobs` (`session_id`) WHERE "jobs"."state" IN ('queued', 'claimed', 'running', 'uncertain');--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`device_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`title` text NOT NULL,
	`channel_id` text NOT NULL,
	`root_ts` text,
	`mode` text DEFAULT 'watch' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `device_conversation` ON `sessions` (`device_id`,`conversation_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `slack_thread` ON `sessions` (`channel_id`,`root_ts`);