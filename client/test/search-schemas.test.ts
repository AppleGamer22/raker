import type { StandardSchemaV1 } from "@tanstack/react-form";
import { describe, expect, it, vi } from "vitest";

import { PostType } from "@/buf/raker/v1/raker_pb";
import { editHistoryCategoriesSchema } from "@/components/result";
import { defaultPostTypes } from "@/lib/utils";
import { highlightSearchSchema, highlightSubmitSchema } from "@/routes/highlight";
import { historyFormSchema, historySearchDefaults, historySearchSchema } from "@/routes/history";
import { updateCategoriesSchema } from "@/routes/index";
import { instagramSearchSchema, instagramSubmitSchema } from "@/routes/instagram";
import { snapchatSearchSchema, snapchatSubmitSchema } from "@/routes/snapchat";
import { storySearchSchema, storySubmitSchema } from "@/routes/story";
import { threadsSearchSchema, threadsSubmitSchema } from "@/routes/threads";
import { tikTokSearchSchema, tikTokSubmitSchema } from "@/routes/tiktok";
import { vscoSearchSchema, vscoSubmitSchema } from "@/routes/vsco";

// map.tsx runs maplibregl.setWorkerUrl at module scope; stub maplibre out like map-sidebar.test.tsx.
vi.mock("maplibre-gl", () => ({
	default: { setWorkerUrl: () => {} },
	GeoJSONSource: class {},
	setWorkerUrl: () => {},
}));
vi.mock("maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url", () => ({ default: "maplibre-worker.mjs" }));
vi.mock("react-map-gl/maplibre", () => ({
	default: () => null,
	Source: () => null,
	Layer: () => null,
	NavigationControl: () => null,
	AttributionControl: () => null,
}));
import { mapSearchSchema } from "@/routes/map";
import { shareSearchSchema } from "@/routes/share";

// Characterization tests for the route search/form schemas, written against the
// Standard Schema interface so they pin behavior (accepted values, defaults,
// coercions, custom messages) independently of the validator library in use.
type StdSchema = StandardSchemaV1<unknown, unknown>;

interface NormalizedIssue {
	message: string;
	path: unknown[];
}

function validate(schema: StdSchema, input: unknown): { value: unknown } | { issues: NormalizedIssue[] } {
	const out = schema["~standard"].validate(input);
	if (out instanceof Promise) throw new Error("expected a synchronous validator");
	if (!("issues" in out)) return { value: out.value };
	return {
		issues: (out.issues ?? []).map((issue) => ({
			message: issue.message,
			path: (issue.path ?? []).map((key) =>
				typeof key === "object" && key !== null && "key" in key ? (key as { key: unknown }).key : key,
			),
		})),
	};
}

function describeInput(input: unknown): string {
	return JSON.stringify(input, (_key, value) => (typeof value === "bigint" ? `${value}n` : value));
}

function expectValue(schema: StdSchema, input: unknown): any {
	const out = validate(schema, input);
	if ("issues" in out) throw new Error(`expected success for ${describeInput(input)}, got issues`);
	expect(out).not.toHaveProperty("issues");
	return (out as { value: unknown }).value;
}

function expectIssues(schema: StdSchema, input: unknown): NormalizedIssue[] {
	const out = validate(schema, input);
	if (!("issues" in out)) throw new Error(`expected issues for ${describeInput(input)}, got success`);
	expect(out).toHaveProperty("issues");
	return (out as { issues: NormalizedIssue[] }).issues;
}

describe("extractor search schemas", () => {
	it("instagram: fills defaults for missing/undefined, preserves valid values, rejects wrong types", () => {
		expect(expectValue(instagramSearchSchema, {})).toEqual({ post: "", incognito: false });
		expect(expectValue(instagramSearchSchema, { post: undefined, incognito: undefined })).toEqual({
			post: "",
			incognito: false,
		});
		expect(expectValue(instagramSearchSchema, { post: "abc", incognito: true })).toEqual({
			post: "abc",
			incognito: true,
		});
		// undeclared keys are stripped
		expect(expectValue(instagramSearchSchema, { post: "abc", extra: 1 })).toEqual({
			post: "abc",
			incognito: false,
		});
		expect(expectIssues(instagramSearchSchema, { post: 123 })[0]?.path).toEqual(["post"]);
		expect(expectIssues(instagramSearchSchema, { incognito: "true" })[0]?.path).toEqual(["incognito"]);
	});

	it("story: defaults the owner, preserves a valid one, rejects a wrong-typed one", () => {
		expect(expectValue(storySearchSchema, {})).toEqual({ owner: "" });
		expect(expectValue(storySearchSchema, { owner: "alice" })).toEqual({ owner: "alice" });
		expect(expectIssues(storySearchSchema, { owner: 42 })[0]?.path).toEqual(["owner"]);
	});

	it("highlight: defaults the highlight, preserves a valid one, rejects a wrong-typed one", () => {
		expect(expectValue(highlightSearchSchema, {})).toEqual({ highlight: "" });
		expect(expectValue(highlightSearchSchema, { highlight: "123" })).toEqual({ highlight: "123" });
		expect(expectIssues(highlightSearchSchema, { highlight: null })[0]?.path).toEqual(["highlight"]);
	});

	it("threads: defaults owner/post/incognito, preserves valid values, rejects wrong types", () => {
		expect(expectValue(threadsSearchSchema, {})).toEqual({ owner: "", post: "", incognito: false });
		expect(expectValue(threadsSearchSchema, { owner: "alice", post: "42", incognito: true })).toEqual({
			owner: "alice",
			post: "42",
			incognito: true,
		});
		const issues = expectIssues(threadsSearchSchema, { owner: 1, post: false, incognito: "yes" });
		expect(issues.map((i) => i.path[0])).toEqual(expect.arrayContaining(["owner", "post", "incognito"]));
	});

	it("tiktok: defaults owner/post/incognito and rejects wrong types", () => {
		expect(expectValue(tikTokSearchSchema, {})).toEqual({ owner: "", post: "", incognito: false });
		const issues = expectIssues(tikTokSearchSchema, { owner: null, post: 7, incognito: 1 });
		expect(issues.map((i) => i.path[0])).toEqual(expect.arrayContaining(["owner", "post", "incognito"]));
	});

	it("vsco: defaults owner/post, preserves valid values, rejects wrong types", () => {
		expect(expectValue(vscoSearchSchema, {})).toEqual({ owner: "", post: "" });
		expect(expectValue(vscoSearchSchema, { owner: "alice", post: "media/1" })).toEqual({
			owner: "alice",
			post: "media/1",
		});
		const issues = expectIssues(vscoSearchSchema, { owner: [], post: {} });
		expect(issues.map((i) => i.path[0])).toEqual(expect.arrayContaining(["owner", "post"]));
	});

	it("snapchat: defaults owner/highlight and rejects wrong types", () => {
		expect(expectValue(snapchatSearchSchema, {})).toEqual({ owner: "", highlight: "" });
		const issues = expectIssues(snapchatSearchSchema, { owner: 0, highlight: true });
		expect(issues.map((i) => i.path[0])).toEqual(expect.arrayContaining(["owner", "highlight"]));
	});

	it("rejects non-object search input", () => {
		for (const schema of [instagramSearchSchema, storySearchSchema, threadsSearchSchema]) {
			expect(expectIssues(schema, null)).toHaveLength(1);
			expect(expectIssues(schema, "x")).toHaveLength(1);
		}
	});
});

describe("extractor submit schemas", () => {
	it("instagram: requires a non-empty post with the custom message", () => {
		const issues = expectIssues(instagramSubmitSchema, { post: "" });
		expect(issues).toContainEqual(expect.objectContaining({ path: ["post"], message: "post ID is required" }));
		expect(expectValue(instagramSubmitSchema, { post: "abc" })).toEqual({ post: "abc", incognito: false });
		// incognito still defaults when missing, but a wrong-typed value is an error
		expect(expectIssues(instagramSubmitSchema, { post: "abc", incognito: "true" })[0]?.path).toEqual(["incognito"]);
		expectIssues(instagramSubmitSchema, {});
		expectIssues(instagramSubmitSchema, { post: 123 });
	});

	it("story: requires a non-empty owner with the custom message", () => {
		const issues = expectIssues(storySubmitSchema, { owner: "" });
		expect(issues).toContainEqual(expect.objectContaining({ path: ["owner"], message: "story owner is required" }));
		expect(expectValue(storySubmitSchema, { owner: "alice" })).toEqual({ owner: "alice" });
	});

	it("highlight: requires a non-empty highlight with the custom message", () => {
		const issues = expectIssues(highlightSubmitSchema, { highlight: "" });
		expect(issues).toContainEqual(
			expect.objectContaining({ path: ["highlight"], message: "highlight ID is required" }),
		);
		expect(expectValue(highlightSubmitSchema, { highlight: "123" })).toEqual({ highlight: "123" });
	});

	it("threads: requires owner and post with their custom messages", () => {
		expect(expectIssues(threadsSubmitSchema, { owner: "", post: "1" })).toContainEqual(
			expect.objectContaining({ path: ["owner"], message: "post owner is required" }),
		);
		expect(expectIssues(threadsSubmitSchema, { owner: "alice", post: "" })).toContainEqual(
			expect.objectContaining({ path: ["post"], message: "post ID is required" }),
		);
		expect(expectValue(threadsSubmitSchema, { owner: "alice", post: "1" })).toEqual({
			owner: "alice",
			post: "1",
			incognito: false,
		});
	});

	it("tiktok: owner may be empty but the post is required", () => {
		expect(expectValue(tikTokSubmitSchema, { owner: "", post: "123" })).toEqual({
			owner: "",
			post: "123",
			incognito: false,
		});
		expect(expectIssues(tikTokSubmitSchema, { owner: "alice", post: "" })).toContainEqual(
			expect.objectContaining({ path: ["post"], message: "post ID is required" }),
		);
	});

	it("vsco: requires owner and post with their custom messages", () => {
		expect(expectIssues(vscoSubmitSchema, { owner: "", post: "1" })).toContainEqual(
			expect.objectContaining({ path: ["owner"], message: "post owner is required" }),
		);
		expect(expectIssues(vscoSubmitSchema, { owner: "alice", post: "" })).toContainEqual(
			expect.objectContaining({ path: ["post"], message: "post ID is required" }),
		);
	});

	it("snapchat: requires an owner but the highlight may be empty", () => {
		expect(expectValue(snapchatSubmitSchema, { owner: "alice", highlight: "" })).toEqual({
			owner: "alice",
			highlight: "",
		});
		expect(expectIssues(snapchatSubmitSchema, { owner: "", highlight: "1" })).toContainEqual(
			expect.objectContaining({ path: ["owner"], message: "post owner is required" }),
		);
	});
});

describe("share search schema", () => {
	it("defaults title/text/url and rejects invalid types", () => {
		expect(expectValue(shareSearchSchema, {})).toEqual({ title: "", text: "", url: "" });
		const issues = expectIssues(shareSearchSchema, { title: 1, text: null, url: [] });
		expect(issues.map((i) => i.path[0])).toEqual(expect.arrayContaining(["title", "text", "url"]));
		expect(expectValue(shareSearchSchema, { title: "t", text: "x", url: "https://example.com" })).toEqual({
			title: "t",
			text: "x",
			url: "https://example.com",
		});
	});
});

// Annotated so ArkType's precompiler can tell plain validated data (incl. its
// `to` search param) apart from a validator's own `.to()` method.
interface HistorySearchData {
	types: PostType[];
	exclusive: boolean;
	categories: string[];
	page: bigint;
	owners: Array<{ owner: string; type: number }>;
	from?: Date;
	to?: Date;
	[key: string]: unknown;
}

interface HistoryFormData {
	types: PostType[];
	dates: { from?: unknown; to?: Date };
}

describe("history search schema", () => {
	it("fills every default for empty input", () => {
		const data: HistorySearchData = expectValue(historySearchSchema, {});
		expect(data.types).toEqual(historySearchDefaults.types);
		expect(data.types).toEqual(defaultPostTypes);
		expect(data.exclusive).toBe(false);
		expect(data.categories).toEqual([]);
		expect(data.page).toBe(1n);
		expect(data.owners).toEqual([]);
		expect(data.from).toBeUndefined();
		expect(data.to).toBeUndefined();
	});

	it("coerces page to a bigint >= 1, falling back to 1n for anything else", () => {
		expect(expectValue(historySearchSchema, { page: "2" }).page).toBe(2n);
		expect(expectValue(historySearchSchema, { page: 3 }).page).toBe(3n);
		expect(expectValue(historySearchSchema, { page: 4n }).page).toBe(4n);
		for (const page of ["0", "-1", "abc", 0, 2.5, null, undefined]) {
			expect(expectValue(historySearchSchema, { page }).page).toBe(1n);
		}
	});

	it("keeps valid types and rejects invalid ones", () => {
		expect(expectValue(historySearchSchema, { types: [PostType.Instagram, PostType.TikTok] }).types).toEqual([
			PostType.Instagram,
			PostType.TikTok,
		]);
		for (const types of [[99], ["Instagram"], "x", [PostType.VSCO, "bogus"]]) {
			expect(expectIssues(historySearchSchema, { types })[0]?.path[0]).toBe("types");
		}
	});

	it("defaults exclusive unless it is a real boolean, and rejects non-boolean/non-string-array values", () => {
		expect(expectValue(historySearchSchema, { exclusive: true }).exclusive).toBe(true);
		for (const exclusive of ["true", 1, null]) {
			expect(expectIssues(historySearchSchema, { exclusive })[0]?.path).toEqual(["exclusive"]);
		}
		expect(expectValue(historySearchSchema, { categories: ["a", "b"] }).categories).toEqual(["a", "b"]);
		expect(expectIssues(historySearchSchema, { categories: ["a", 1] })[0]?.path).toEqual(["categories", 1]);
	});

	it("coerces from/to to dates, falling back to undefined, and rejects a future to", () => {
		expect(expectValue(historySearchSchema, { from: "2025-01-01" }).from).toEqual(new Date("2025-01-01"));
		expect(expectValue(historySearchSchema, { from: "not-a-date" }).from).toBeUndefined();
		// z.coerce.date() semantics: numeric epoch and null both coerce to real dates
		expect(expectValue(historySearchSchema, { from: 0 }).from).toEqual(new Date(0));
		expect(expectValue(historySearchSchema, { from: null }).from).toEqual(new Date(0));

		expect((expectValue(historySearchSchema, { to: "2020-01-01" }) as HistorySearchData).to).toEqual(
			new Date("2020-01-01"),
		);
		expect((expectValue(historySearchSchema, { to: "garbage" }) as HistorySearchData).to).toBeUndefined();
		const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
		expect((expectValue(historySearchSchema, { to: future }) as HistorySearchData).to).toBeUndefined();
	});

	it("keeps valid owners (including the -1 any-type wildcard) and rejects invalid ones", () => {
		expect(
			expectValue(historySearchSchema, { owners: [{ owner: "alice", type: PostType.Instagram }] }).owners,
		).toEqual([{ owner: "alice", type: PostType.Instagram }]);
		expect(expectValue(historySearchSchema, { owners: [{ owner: "alice", type: -1 }] }).owners).toEqual([
			{ owner: "alice", type: -1 },
		]);
		for (const owners of [[{ owner: "alice", type: 99 }], [{ owner: 5, type: 0 }], "x", [{ type: 0 }]]) {
			expect(expectIssues(historySearchSchema, { owners })[0]?.path[0]).toBe("owners");
		}
	});

	it("strips undeclared keys and rejects non-object input", () => {
		const data: HistorySearchData = expectValue(historySearchSchema, { page: "2", hacker: true });
		expect(data.page).toBe(2n);
		expect(data.hacker).toBeUndefined();
		expect(expectIssues(historySearchSchema, null)).toHaveLength(1);
	});
});

describe("map search schema", () => {
	it("shares the history defaults/coercions", () => {
		const data: HistorySearchData = expectValue(mapSearchSchema, {});
		expect(data.types).toEqual(defaultPostTypes);
		expect(data.page).toBe(1n);
		expect(data.exclusive).toBe(false);
		expect(data.categories).toEqual([]);
		expect(data.owners).toEqual([]);
		expect(expectValue(mapSearchSchema, { page: "3" }).page).toBe(3n);
		expect(expectValue(mapSearchSchema, { page: "abc" }).page).toBe(1n);
		expect(expectValue(mapSearchSchema, { types: [PostType.VSCO] }).types).toEqual([PostType.VSCO]);
		const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
		expect((expectValue(mapSearchSchema, { to: future }) as HistorySearchData).to).toBeUndefined();
	});
});

describe("history form schema", () => {
	const baseForm = {
		types: [PostType.Instagram],
		exclusive: false,
		categories: ["travel"],
		ownersSearchValue: [{ owner: "alice", type: -1 }],
	};

	it("accepts a valid form value with a from-only date range", () => {
		const from = new Date(2020, 0, 1);
		const data: HistoryFormData = expectValue(historyFormSchema, { ...baseForm, dates: { from } });
		expect(data.types).toEqual([PostType.Instagram]);
		expect(data.dates.from).toEqual(from);
	});

	it("falls back for missing/undefined dates and rejects junk/null dates", () => {
		for (const input of [{}, { dates: undefined }]) {
			const data: HistoryFormData = expectValue(historyFormSchema, { ...baseForm, ...input });
			const dates: { from?: unknown; to?: Date } = data.dates;
			expect(dates.from).toBeUndefined();
			expect(dates.to).toBeUndefined();
		}
		for (const input of [{ dates: "junk" }, { dates: null }]) {
			expect(expectIssues(historyFormSchema, { ...baseForm, ...input })[0]?.path).toEqual(["dates"]);
		}
	});

	it("z.custom from accepts any runtime value unchanged", () => {
		const data: HistoryFormData = expectValue(historyFormSchema, { ...baseForm, dates: { from: "not-a-date" } });
		expect(data.dates.from).toBe("not-a-date");
	});

	// Inherited quirk: the old z.date().max(new Date().getDate()) bounds `to` by the
	// day-of-month as a millisecond timestamp, so any real `to` date exceeds it and
	// the whole dates object is discarded (validation only; form values are untouched,
	// so date-range searches still submit with the picked dates) -- the to>=from
	// refine therefore never fires.
	it("discards the whole dates object whenever a real to date is present (max(getDate()) quirk)", () => {
		const data: HistoryFormData = expectValue(historyFormSchema, {
			...baseForm,
			dates: { from: new Date(2020, 0, 1), to: new Date(2021, 0, 1) },
		});
		const dates: { from?: unknown; to?: Date } = data.dates;
		expect(dates.from).toBeUndefined();
		expect(dates.to).toBeUndefined();
	});

	it("rejects invalid types/ownersSearchValue (no catch on those fields)", () => {
		expect(expectIssues(historyFormSchema, { ...baseForm, types: 5 })[0]?.path).toEqual(["types"]);
		expect(
			expectIssues(historyFormSchema, { ...baseForm, ownersSearchValue: [{ owner: "a", type: 99 }] })[0]?.path,
		).toEqual(["ownersSearchValue", 0, "type"]);
		expectIssues(historyFormSchema, { ...baseForm, exclusive: "yes" });
		expectIssues(historyFormSchema, { ...baseForm, categories: [1] });
	});
});

describe("category schemas", () => {
	it("index updateCategoriesSchema: elements must be strings and the array itself is required", () => {
		expect(expectValue(updateCategoriesSchema, { categories: [] })).toEqual({ categories: [] });
		expect(expectIssues(updateCategoriesSchema, { categories: ["a", 5, null, "b"] })[0]?.path).toEqual([
			"categories",
			1,
		]);
		expect(expectIssues(updateCategoriesSchema, {})[0]?.path).toEqual(["categories"]);
		expect(expectIssues(updateCategoriesSchema, { categories: "a" })[0]?.path).toEqual(["categories"]);
	});

	it("result editHistoryCategoriesSchema: defaults when missing/undefined, rejects invalid values", () => {
		expect(expectValue(editHistoryCategoriesSchema, {})).toEqual({ categories: [] });
		expect(expectValue(editHistoryCategoriesSchema, { categories: undefined })).toEqual({ categories: [] });
		expect(expectValue(editHistoryCategoriesSchema, { categories: ["a"] })).toEqual({ categories: ["a"] });
		expect(expectIssues(editHistoryCategoriesSchema, { categories: [1] })[0]?.path).toEqual(["categories", 0]);
		expect(expectIssues(editHistoryCategoriesSchema, { categories: "a" })[0]?.path).toEqual(["categories"]);
	});
});
