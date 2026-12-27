import "@/lib/arktype-config";
import { type } from "arktype";

import { HistoryOwnersType, PostTypeArrayType } from "@/lib/arktype";
import { defaultPostTypes } from "@/lib/utils";

// All route search/form schemas live here, apart from the route components
// that consume them: TanStack Router's code splitter rewrites route modules
// into shared virtual modules, which ArkType's precompiler cannot write
// validators inside. Route files re-export these consts. ark.json also sets
// prune:false: with prune on, Babel/devtools rewriting this module's
// precompiled output fails the production build.

// Fallback pipes below take each field's own type | undefined as input, so
// missing/undefined values fall back to defaults while wrong-typed present
// values are validation errors. The exceptions are the coercion fields,
// whose producers send wider inputs: page (URL strings/numbers, in-app
// bigints) and the dates (URL strings/numbers, in-app Date instances).
const DateParam = type("string | number | boolean | Date | null | undefined");

export const instagramSearchSchema = type({
	post: type("string | undefined")
		.pipe((v) => (typeof v === "string" ? v : ""))
		.default(""),
	incognito: type("boolean | undefined")
		.pipe((v) => (typeof v === "boolean" ? v : false))
		.default(false),
});

export const instagramSubmitSchema = instagramSearchSchema.merge({
	post: type.string.atLeastLength(1, "post ID is required"),
});

export const storySearchSchema = type({
	owner: type("string | undefined")
		.pipe((v) => (typeof v === "string" ? v : ""))
		.default(""),
});

export const storySubmitSchema = storySearchSchema.merge({
	owner: type.string.atLeastLength(1, "story owner is required"),
});

export const highlightSearchSchema = type({
	highlight: type("string | undefined")
		.pipe((v) => (typeof v === "string" ? v : ""))
		.default(""),
});

export const highlightSubmitSchema = highlightSearchSchema.merge({
	highlight: type.string.atLeastLength(1, "highlight ID is required"),
});

export const threadsSearchSchema = type({
	owner: type("string | undefined")
		.pipe((v) => (typeof v === "string" ? v : ""))
		.default(""),
	post: type("string | undefined")
		.pipe((v) => (typeof v === "string" ? v : ""))
		.default(""),
	incognito: type("boolean | undefined")
		.pipe((v) => (typeof v === "boolean" ? v : false))
		.default(false),
});

export const threadsSubmitSchema = threadsSearchSchema.merge({
	owner: type.string.atLeastLength(1, "post owner is required"),
	post: type.string.atLeastLength(1, "post ID is required"),
});

export const tikTokSearchSchema = type({
	owner: type("string | undefined")
		.pipe((v) => (typeof v === "string" ? v : ""))
		.default(""),
	post: type("string | undefined")
		.pipe((v) => (typeof v === "string" ? v : ""))
		.default(""),
	incognito: type("boolean | undefined")
		.pipe((v) => (typeof v === "boolean" ? v : false))
		.default(false),
});

export const tikTokSubmitSchema = tikTokSearchSchema.merge({
	// the owner may be empty: short links resolve to the
	// handle-less https://www.tiktok.com/@/video/ID form
	owner: "string",
	post: type.string.atLeastLength(1, "post ID is required"),
});

export const vscoSearchSchema = type({
	owner: type("string | undefined")
		.pipe((v) => (typeof v === "string" ? v : ""))
		.default(""),
	post: type("string | undefined")
		.pipe((v) => (typeof v === "string" ? v : ""))
		.default(""),
});

export const vscoSubmitSchema = vscoSearchSchema.merge({
	owner: type.string.atLeastLength(1, "post owner is required"),
	post: type.string.atLeastLength(1, "post ID is required"),
});

export const snapchatSearchSchema = type({
	owner: type("string | undefined")
		.pipe((v) => (typeof v === "string" ? v : ""))
		.default(""),
	highlight: type("string | undefined")
		.pipe((v) => (typeof v === "string" ? v : ""))
		.default(""),
});

export const snapchatSubmitSchema = snapchatSearchSchema.merge({
	owner: type.string.atLeastLength(1, "post owner is required"),
	highlight: "string",
});

export const shareSearchSchema = type({
	title: type("string | undefined")
		.pipe((v) => (typeof v === "string" ? v : ""))
		.default(""),
	text: type("string | undefined")
		.pipe((v) => (typeof v === "string" ? v : ""))
		.default(""),
	url: type("string | undefined")
		.pipe((v) => (typeof v === "string" ? v : ""))
		.default(""),
});

export const historySearchSchema = type({
	types: PostTypeArrayType.or("undefined")
		.pipe((v) => v ?? [...defaultPostTypes])
		.default(() => [...defaultPostTypes]),
	exclusive: type("boolean | undefined")
		.pipe((v) => (typeof v === "boolean" ? v : false))
		.default(false),
	categories: type("string[] | undefined")
		.pipe((v) => v ?? [])
		.default(() => []),
	from: DateParam.pipe((v) => {
		const date = v instanceof Date ? v : new Date(v as string);
		return Number.isNaN(date.getTime()) ? undefined : date;
	}).default(undefined),
	to: DateParam.pipe((v) => {
		const date = v instanceof Date ? v : new Date(v as string);
		return Number.isNaN(date.getTime()) || date > new Date() ? undefined : date;
	}).default(undefined),
	page: type("string | number | bigint | null | undefined")
		.pipe((v) => {
			try {
				const page = typeof v === "bigint" ? v : BigInt(v as string);
				return page >= 1n ? page : 1n;
			} catch {
				return 1n;
			}
		})
		.default(1n),
	owners: HistoryOwnersType.or("undefined")
		.pipe((v) => v ?? [])
		.default(() => []),
});

export const mapSearchSchema = historySearchSchema;

// Bounded exactly like the previous z.date().max(new Date().getDate()): the
// day-of-month is taken as a millisecond timestamp, so any real-world date
// exceeds the bound and the dates object falls back wholesale (see tests).
const BoundedHistoryDate = type("Date").narrow((date) => date.getTime() <= new Date().getDate());

const HistoryDates = type({
	from: type.unknown.narrow((_v): _v is Date | undefined => true),
	"to?": BoundedHistoryDate,
});

// The form dates input shape without the bound, so real date ranges reach
// the fallback pipe below and are discarded wholesale on bound failure --
// the previous behavior, under which form submission proceeded with the
// picked dates (validation here never transforms the form's own values).
const HistoryDatesInput = type({
	from: type.unknown.narrow((_v): _v is Date | undefined => true),
	"to?": "Date",
});

export const historyFormSchema = type({
	types: PostTypeArrayType,
	exclusive: "boolean",
	categories: "string[]",
	dates: HistoryDatesInput.or("undefined")
		.pipe((v) => {
			if (v === undefined) return { from: undefined };
			const out = HistoryDates(v);
			return out instanceof type.errors ? { from: undefined } : out;
		})
		.narrow((dates, ctx) =>
			dates.from && dates.to
				? dates.to >= dates.from ||
					ctx.reject({
						message: "The 'to' date cannot be earlier than the 'from' date.",
						relativePath: ["to"],
					})
				: true,
		)
		.default(() => ({ from: undefined })),
	ownersSearchValue: HistoryOwnersType,
});

export const updateCategoriesSchema = type({
	categories: type("string | undefined")
		.pipe((v) => v ?? "")
		.array(),
});

export const editHistoryCategoriesSchema = type({
	categories: type("string[] | undefined")
		.pipe((v) => v ?? [])
		.default(() => []),
});
