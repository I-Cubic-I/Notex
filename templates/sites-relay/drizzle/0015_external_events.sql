CREATE TABLE `event_bindings` (
	`id` text PRIMARY KEY NOT NULL,
	`device_id` text NOT NULL,
	`session_id` text NOT NULL,
	`registration_key` text NOT NULL,
	`alias` text NOT NULL,
	`mention` text NOT NULL,
	`created_at` integer NOT NULL,
	`revoked_at` integer,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `event_binding_alias` ON `event_bindings` (`device_id`,`alias`);--> statement-breakpoint
CREATE UNIQUE INDEX `active_event_alias` ON `event_bindings` (`device_id`,`alias`) WHERE "event_bindings"."revoked_at" IS NULL;--> statement-breakpoint
CREATE TABLE `external_events` (
	`id` text PRIMARY KEY NOT NULL,
	`binding_id` text NOT NULL,
	`session_id` text NOT NULL,
	`run_id` text NOT NULL,
	`event_key` text NOT NULL,
	`payload` text NOT NULL,
	`state` text DEFAULT 'pending' NOT NULL,
	`created_at` integer NOT NULL,
	`available_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`error` text,
	FOREIGN KEY (`binding_id`) REFERENCES `event_bindings`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `external_event_dedupe` ON `external_events` (`session_id`,`run_id`,`event_key`);--> statement-breakpoint
CREATE INDEX `external_event_queue` ON `external_events` (`state`,`available_at`);--> statement-breakpoint
CREATE INDEX `external_event_binding` ON `external_events` (`binding_id`,`state`);
--> statement-breakpoint
CREATE INDEX `external_event_updated` ON `external_events` (`state`,`updated_at`);
--> statement-breakpoint
CREATE INDEX `delivery_updated` ON `deliveries` (`state`,`updated_at`);
