CREATE TABLE `receivers` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`token_hash` text,
	`pairing_hash` text,
	`pairing_expires` integer,
	`created_at` integer NOT NULL,
	`last_seen` integer,
	`revoked` integer DEFAULT 0 NOT NULL,
	`socket_connected` integer DEFAULT 0 NOT NULL,
	`pending_count` integer DEFAULT 0 NOT NULL,
	`failed_count` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `receiver_token` ON `receivers` (`token_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `receiver_pairing` ON `receivers` (`pairing_hash`);