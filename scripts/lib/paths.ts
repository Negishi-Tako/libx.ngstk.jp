import path from "node:path";

export const ROOT = path.resolve(import.meta.dirname, "../..");

export function fromRoot(...segments: string[]): string {
	return path.join(ROOT, ...segments);
}
