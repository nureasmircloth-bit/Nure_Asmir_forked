ALTER TABLE `products` ADD `new_arrival_until` integer;--> statement-breakpoint
UPDATE `products` SET `new_arrival_until` = (cast(strftime('%s','now') as integer) + 30 * 86400) * 1000 WHERE `id` IN (SELECT `id` FROM `products` WHERE `status` = 'published' ORDER BY `published_at` DESC, `created_at` DESC LIMIT 12);
