-- 最初のマイグレーション（api.md 2.2）。
--
-- drizzle-kit generate（drizzle-kit 0.31.11）の出力に、次を手で追記している。
--   * すべての表に STRICT
--   * retired_usernames と usage_counters に WITHOUT ROWID
-- drizzle-kit はこの2つを出力しない（docs/design/verified-facts.md）。CHECK 制約と部分インデックスは
-- 生成されたものをそのまま使っている。表を追加するマイグレーションでも同じ追記をすること。
--
-- 適用済みのマイグレーションは変更しない（quality.md 6.2）。
CREATE TABLE `books` (
	`id` text PRIMARY KEY NOT NULL,
	`isbn13` text,
	`title` text NOT NULL,
	`authors` text DEFAULT '[]' NOT NULL,
	`publisher` text DEFAULT '' NOT NULL,
	`published_on` text DEFAULT '' NOT NULL,
	`cover_url` text DEFAULT '' NOT NULL,
	`source` text NOT NULL,
	`created_by` text,
	`fetched_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "books_source_check" CHECK("books"."source" IN ('openbd','ndl','manual')),
	CONSTRAINT "books_manual_created_by_check" CHECK(("books"."source" = 'manual') = ("books"."created_by" IS NOT NULL)),
	CONSTRAINT "books_manual_isbn_check" CHECK(("books"."source" = 'manual') = ("books"."isbn13" IS NULL))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `books_isbn13_unique` ON `books` (`isbn13`);--> statement-breakpoint
CREATE INDEX `books_created_by` ON `books` (`created_by`) WHERE "books"."created_by" IS NOT NULL;--> statement-breakpoint
CREATE TABLE `consumed_challenges` (
	`challenge_hash` text PRIMARY KEY NOT NULL,
	`expires_at` text NOT NULL
) STRICT;
--> statement-breakpoint
CREATE TABLE `passkeys` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`credential_id` text NOT NULL,
	`public_key` text NOT NULL,
	`counter` integer DEFAULT 0 NOT NULL,
	`transports` text DEFAULT '[]' NOT NULL,
	`device_type` text NOT NULL,
	`backed_up` integer DEFAULT 0 NOT NULL,
	`label` text NOT NULL,
	`created_at` text NOT NULL,
	`last_used_at` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `passkeys_credential_id_unique` ON `passkeys` (`credential_id`);--> statement-breakpoint
CREATE INDEX `passkeys_user` ON `passkeys` (`user_id`);--> statement-breakpoint
CREATE TABLE `readings` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`book_id` text NOT NULL,
	`status` text NOT NULL,
	`visibility` text DEFAULT 'public' NOT NULL,
	`started_on` text,
	`finished_on` text,
	`sort_key` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`book_id`) REFERENCES `books`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "readings_status_check" CHECK("readings"."status" IN ('reading','finished')),
	CONSTRAINT "readings_visibility_check" CHECK("readings"."visibility" IN ('public','private')),
	CONSTRAINT "readings_finished_on_check" CHECK(("readings"."status" = 'finished') = ("readings"."finished_on" IS NOT NULL)),
	CONSTRAINT "readings_started_on_check" CHECK("readings"."status" = 'finished' OR "readings"."started_on" IS NOT NULL),
	CONSTRAINT "readings_date_order_check" CHECK("readings"."started_on" IS NULL OR "readings"."finished_on" IS NULL OR "readings"."finished_on" >= "readings"."started_on")
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `readings_one_active` ON `readings` (`user_id`,`book_id`) WHERE "readings"."status" = 'reading';--> statement-breakpoint
CREATE INDEX `readings_public` ON `readings` (`user_id`,`visibility`,`status`,"sort_key" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX `readings_mine` ON `readings` (`user_id`,`status`,"sort_key" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX `readings_book` ON `readings` (`book_id`);--> statement-breakpoint
CREATE TABLE `recovery_codes` (
	`code_hash` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`used_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
) STRICT;
--> statement-breakpoint
CREATE INDEX `recovery_codes_user` ON `recovery_codes` (`user_id`);--> statement-breakpoint
CREATE TABLE `retired_usernames` (
	`username` text PRIMARY KEY NOT NULL
) STRICT, WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `sessions` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`id` text NOT NULL,
	`user_id` text NOT NULL,
	`scope` text DEFAULT 'full' NOT NULL,
	`auth_method` text NOT NULL,
	`authenticated_at` text NOT NULL,
	`user_agent_summary` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL,
	`last_seen_at` text NOT NULL,
	`expires_at` text NOT NULL,
	`absolute_expires_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "sessions_scope_check" CHECK("sessions"."scope" IN ('full','recovery')),
	CONSTRAINT "sessions_auth_method_check" CHECK("sessions"."auth_method" IN ('passkey','recovery_code'))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `sessions_id_unique` ON `sessions` (`id`);--> statement-breakpoint
CREATE INDEX `sessions_user` ON `sessions` (`user_id`);--> statement-breakpoint
CREATE INDEX `sessions_expires` ON `sessions` (`expires_at`);--> statement-breakpoint
CREATE TABLE `usage_counters` (
	`subject` text NOT NULL,
	`metric` text NOT NULL,
	`window_start` text NOT NULL,
	`count` integer NOT NULL,
	PRIMARY KEY(`subject`, `metric`, `window_start`)
) STRICT, WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`username` text NOT NULL,
	`display_name` text NOT NULL,
	`profile_visibility` text DEFAULT 'private' NOT NULL,
	`webauthn_user_handle` text NOT NULL,
	`terms_version` text NOT NULL,
	`terms_agreed_at` text NOT NULL,
	`public_reading_count` integer DEFAULT 0 NOT NULL,
	`public_finished_count` integer DEFAULT 0 NOT NULL,
	`readings_total` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT "users_profile_visibility_check" CHECK("users"."profile_visibility" IN ('public','private'))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `users_username_unique` ON `users` (`username`);--> statement-breakpoint
CREATE UNIQUE INDEX `users_webauthn_user_handle_unique` ON `users` (`webauthn_user_handle`);