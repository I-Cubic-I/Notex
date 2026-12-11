CREATE TABLE `device_diagnostics` (
	`device_id` text PRIMARY KEY NOT NULL,
	`sequence` integer NOT NULL,
	`report_json` text NOT NULL,
	`checked_at` integer NOT NULL,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE no action
);
