import { sql, type SQL } from "drizzle-orm";

/** A subquery with the ids of a category (by its slug) and of every category inside it, to use as `category_id in ${categoryTreeIds(slug)}`.
 * The product list, the filters panel and the price buttons all use this one, so they always talk about the same products. */
export const categoryTreeIds = (slug: string): SQL =>
  sql`(with recursive tree(id) as (select id from categories where slug = ${slug} union select c.id from categories c join tree on c.parent_id = tree.id) select id from tree)`;
