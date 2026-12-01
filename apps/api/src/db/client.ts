import { drizzle } from "drizzle-orm/d1";
import * as schema from "./schema";

/**
 * Drizzle のクライアント。対話的トランザクション（db.transaction）は使わない。
 * 複数行の原子的更新は db.batch()、競合しうる更新は条件つきの単文で書く（api.md 2.3）。
 */
export function getDb(d1: D1Database) {
	return drizzle(d1, { schema });
}

export type Db = ReturnType<typeof getDb>;
