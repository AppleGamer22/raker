import { describe, expect, it, vi } from "vitest";

import { historySearchSchema, instagramSearchSchema } from "@/lib/schemas";

// ark.json bakes the introspection members onto every standalone validator so
// that runtime reads of them (e.g. TanStack Devtools JSON.stringify-ing form
// events that contain a schema) never hit the dev runtime's "isn't
// precompiled" warning. The indirections below keep the precompiler's
// analyzer from trying to inline these reads as precompiled sites, which it
// cannot do for definitions containing morphs.

const memberKinds = {
	expression: "string",
	description: "string",
	json: "object",
	toJSON: "function",
	toJsonSchema: "function",
} as const;

const boxed: unknown[] = [instagramSearchSchema, historySearchSchema];
const unbox = (index: number): unknown => boxed[index];
const stringify = (value: unknown) => JSON.stringify(value);

describe("arktype precompile integrity", () => {
	it("standalone validators carry their introspection members without warnings", () => {
		const warnings: string[] = [];
		const spy = vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
			warnings.push(args.map(String).join(" "));
		});
		try {
			for (let index = 0; index < boxed.length; index++) {
				const validator = unbox(index) as Record<string, unknown>;
				for (const [key, kind] of Object.entries(memberKinds)) {
					expect(typeof validator[key], `${index}.${key}`).toBe(kind);
				}
				const standard = validator["~standard"] as Record<string, unknown> | undefined;
				expect(standard?.jsonSchema, `${index}.~standard.jsonSchema`).toBeDefined();
				expect(() => stringify(validator)).not.toThrow();
				expect(() => stringify({ validator, list: [validator] })).not.toThrow();
			}
			expect(warnings.filter((warning) => warning.includes("isn't precompiled"))).toEqual([]);
		} finally {
			spy.mockRestore();
		}
	});
});
