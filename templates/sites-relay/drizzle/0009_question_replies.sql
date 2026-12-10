CREATE TABLE `question_frames` (
	`session_id` text PRIMARY KEY NOT NULL,
	`registration_key` text NOT NULL,
	`sequence` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `question_replies` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` text NOT NULL,
	`question_id` text NOT NULL,
	`question_index` integer NOT NULL,
	`value` text NOT NULL,
	`state` text DEFAULT 'queued' NOT NULL,
	`claim_token` text,
	`result` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`question_id`) REFERENCES `questions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `question_reply_event` ON `question_replies` (`event_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `one_question_reply` ON `question_replies` (`question_id`,`question_index`) WHERE "question_replies"."state" IN ('queued','claimed','submitted','uncertain');--> statement-breakpoint
CREATE TABLE `questions` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`device_id` text NOT NULL,
	`registration_key` text NOT NULL,
	`request_json` text NOT NULL,
	`state` text DEFAULT 'pending' NOT NULL,
	`question_index` integer DEFAULT 0 NOT NULL,
	`answers_json` text DEFAULT '[]' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`closed_at` integer,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `one_open_question` ON `questions` (`session_id`) WHERE "questions"."state" IN ('pending','answering','uncertain');--> statement-breakpoint
ALTER TABLE `deliveries` ADD `question_id` text;--> statement-breakpoint
ALTER TABLE `deliveries` ADD `question_index` integer;--> statement-breakpoint
ALTER TABLE `deliveries` ADD `question_status` text;