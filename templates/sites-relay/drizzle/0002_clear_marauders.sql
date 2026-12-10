CREATE TABLE `device_channels` (
	`device_id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`channel_id` text,
	`state` text DEFAULT 'pending' NOT NULL,
	`name_attempt` integer DEFAULT 0 NOT NULL,
	`error` text,
	`lease_token` text,
	`lease_until` integer,
	`available_at` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pc_channel_name` ON `device_channels` (`name`);--> statement-breakpoint
CREATE UNIQUE INDEX `pc_channel_id` ON `device_channels` (`channel_id`);