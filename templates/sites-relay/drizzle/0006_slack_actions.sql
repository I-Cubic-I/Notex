CREATE TABLE `reactions` (
	`event_id` text PRIMARY KEY NOT NULL,
	`delivery_id` text NOT NULL,
	`kind` text NOT NULL,
	`registration_key` text NOT NULL,
	`state` text DEFAULT 'pending' NOT NULL,
	`created_at` integer NOT NULL,
	`available_at` integer DEFAULT 0 NOT NULL,
	`lease_until` integer DEFAULT 0 NOT NULL,
	`error` text,
	FOREIGN KEY (`delivery_id`) REFERENCES `deliveries`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `shortcuts` (
	`id` text PRIMARY KEY NOT NULL,
	`delivery_id` text NOT NULL,
	`name` text NOT NULL,
	`desired` integer DEFAULT 1 NOT NULL,
	`applied` integer DEFAULT 0 NOT NULL,
	`available_at` integer DEFAULT 0 NOT NULL,
	`lease_until` integer DEFAULT 0 NOT NULL,
	`error` text,
	FOREIGN KEY (`delivery_id`) REFERENCES `deliveries`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `completions` ADD `reply_event_id` text;--> statement-breakpoint
ALTER TABLE `controls` ADD `registration_key` text;--> statement-breakpoint
ALTER TABLE `controls` ADD `turn_id` text;--> statement-breakpoint
ALTER TABLE `controls` ADD `delivery_id` text;--> statement-breakpoint
ALTER TABLE `deliveries` ADD `completion_id` text REFERENCES completions(id);--> statement-breakpoint
ALTER TABLE `deliveries` ADD `deleted_at` integer;--> statement-breakpoint
ALTER TABLE `deliveries` ADD `control_id` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `mode_revision` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
UPDATE deliveries SET completion_id=(SELECT c.id FROM completions c WHERE c.session_id=deliveries.session_id
  AND substr(deliveries.id,1,length(c.id)+1)=c.id||':' AND length(deliveries.id)=length(c.id)+5)
WHERE kind='report';
