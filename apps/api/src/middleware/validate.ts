import { zValidator } from "@hono/zod-validator";
import type { ErrorField } from "@libx/shared";
import type { ValidationTargets } from "hono";
import type { ZodType } from "zod";
import { jsonError } from "../lib/http-error";

/**
 * zod での入力検証。失敗時の応答を api.md 5.6 の形にそろえる。
 * - json / query / form: `422 validation_failed` + `fields`
 * - param（`{id}` の形式違いなど）: `404 not_found`（存在しない ID と区別しない）
 *
 * `fields[].code` は、共有スキーマが理由を入れた issue（code = custom）ならその message
 * （`reserved`、`forbidden_word` など）、それ以外は `invalid`。
 */
export const validate = <Target extends keyof ValidationTargets, Schema extends ZodType>(
	target: Target,
	schema: Schema,
) =>
	zValidator(target, schema, (result, c) => {
		if (result.success) return;
		if (target === "param") return jsonError(c, "not_found");
		const fields: ErrorField[] = result.error.issues.slice(0, 20).map((issue) => ({
			path: issue.path.map(String).join("."),
			code:
				issue.code === "custom" && /^[a-z_]{1,40}$/.test(issue.message) ? issue.message : "invalid",
		}));
		return jsonError(c, "validation_failed", fields);
	});
