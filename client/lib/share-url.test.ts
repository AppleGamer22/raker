import { describe, expect, it } from "vitest";

import {
	decodeHighlightField,
	decodeInstagramPostField,
	decodeSnapchatFields,
	decodeStoryOwnerField,
	decodeTikTokFields,
	decodeThreadsFields,
	decodeVSCOFields,
	extractSharedURL,
	isSupportedShareHost,
	parseShareURL,
} from "@/lib/share-url";

describe("extractSharedURL", () => {
	it("prefers the url parameter", () => {
		expect(extractSharedURL({ url: "https://www.instagram.com/p/ABC/", text: "https://vt.tiktok.com/ZSx/" })).toBe(
			"https://www.instagram.com/p/ABC/",
		);
	});

	it("falls back to a link embedded in text", () => {
		expect(extractSharedURL({ url: "", text: "Check this out https://vt.tiktok.com/ZSx/ #fyp" })).toBe(
			"https://vt.tiktok.com/ZSx/",
		);
	});

	it("falls back to a link embedded in the title", () => {
		expect(extractSharedURL({ title: "https://www.instagram.com/p/ABC/" })).toBe(
			"https://www.instagram.com/p/ABC/",
		);
	});

	it("returns null when no parameter contains a link", () => {
		expect(extractSharedURL({ title: "a photo", text: "look at this", url: "" })).toBeNull();
		expect(extractSharedURL({})).toBeNull();
	});
});

describe("parseShareURL", () => {
	it("parses Instagram post URLs", () => {
		expect(parseShareURL("https://www.instagram.com/p/CbgDyqkFBdj/?igsh=xyz")).toEqual({
			platform: "instagram",
			post: "CbgDyqkFBdj",
		});
	});

	it("parses Instagram reel URLs", () => {
		expect(parseShareURL("https://www.instagram.com/reel/Dd1gQBsCWE8/")).toEqual({
			platform: "instagram",
			post: "Dd1gQBsCWE8",
		});
		expect(parseShareURL("https://www.instagram.com/reels/Dd1gQBsCWE8/")).toEqual({
			platform: "instagram",
			post: "Dd1gQBsCWE8",
		});
		expect(parseShareURL("https://www.instagram.com/nasa/reel/Dd1gQBsCWE8/")).toEqual({
			platform: "instagram",
			post: "Dd1gQBsCWE8",
		});
	});

	it("rejects Instagram audio pages", () => {
		expect(parseShareURL("https://www.instagram.com/reels/audio/12345/")).toBeNull();
	});

	it("parses the short host", () => {
		expect(parseShareURL("https://instagr.am/p/BKyN0E2AApX/")).toEqual({
			platform: "instagram",
			post: "BKyN0E2AApX",
		});
	});

	it("does not decode minified Instagram share links", () => {
		expect(parseShareURL("https://www.instagram.com/share/p/BAKO-f_Mje/")).toBeNull();
		expect(parseShareURL("https://www.instagram.com/share/BAKKjyVovY/")).toBeNull();
	});

	it("parses Instagram story URLs into the story owner", () => {
		expect(parseShareURL("https://www.instagram.com/stories/nasa/1234567/")).toEqual({
			platform: "story",
			owner: "nasa",
		});
		expect(parseShareURL("https://www.instagram.com/stories/nasa")).toEqual({
			platform: "story",
			owner: "nasa",
		});
	});

	it("parses Instagram highlight URLs", () => {
		expect(parseShareURL("https://www.instagram.com/stories/highlights/17980123/")).toEqual({
			platform: "highlight",
			highlight: "17980123",
		});
		expect(parseShareURL("https://www.instagram.com/stories/find/highlights/17980123/")).toEqual({
			platform: "highlight",
			highlight: "17980123",
		});
	});

	it("parses TikTok post URLs", () => {
		expect(parseShareURL("https://www.tiktok.com/@tiktok/video/7106594312292453675?is_from_webapp=1")).toEqual({
			platform: "tiktok",
			owner: "tiktok",
			post: "7106594312292453675",
		});
		expect(parseShareURL("https://www.tiktok.com/@tiktok/photo/7667319413741276449")).toEqual({
			platform: "tiktok",
			owner: "tiktok",
			post: "7667319413741276449",
		});
	});

	it("parses handle-less TikTok URLs from resolved short links", () => {
		expect(parseShareURL("https://www.tiktok.com/@/video/7490134476773772562")).toEqual({
			platform: "tiktok",
			owner: "",
			post: "7490134476773772562",
		});
	});

	it("parses legacy mobile TikTok URLs", () => {
		expect(parseShareURL("https://m.tiktok.com/v/6841927751578946822.html")).toEqual({
			platform: "tiktok",
			owner: "",
			post: "6841927751578946822",
		});
	});

	it("does not decode minified TikTok short links", () => {
		expect(parseShareURL("https://vt.tiktok.com/ZS4Ng6129/")).toBeNull();
		expect(parseShareURL("https://vm.tiktok.com/ZMeh1yKUQ/")).toBeNull();
		expect(parseShareURL("https://lite.tiktok.com/t/ZSY987654/")).toBeNull();
		expect(parseShareURL("https://www.tiktok.com/t/ZTAbcdef/")).toBeNull();
	});

	it("does not decode minified VSCO short links", () => {
		expect(parseShareURL("https://vs.co/AbCd123/")).toBeNull();
	});

	it("parses Threads post URLs", () => {
		expect(parseShareURL("https://www.threads.net/@nasa/post/C8xyz123")).toEqual({
			platform: "threads",
			owner: "nasa",
			post: "C8xyz123",
		});
		expect(parseShareURL("https://www.threads.com/@nasa/post/C8xyz123")).toEqual({
			platform: "threads",
			owner: "nasa",
			post: "C8xyz123",
		});
	});

	it("parses VSCO media URLs", () => {
		expect(parseShareURL("https://vsco.co/producedbymeee/media/68755110232dc1dc6ad53c48")).toEqual({
			platform: "vsco",
			owner: "producedbymeee",
			post: "68755110232dc1dc6ad53c48",
		});
		expect(parseShareURL("https://vsco.co/producedbymeee/images/68755110232dc1dc6ad53c48")).toEqual({
			platform: "vsco",
			owner: "producedbymeee",
			post: "68755110232dc1dc6ad53c48",
		});
	});

	it("parses Snapchat highlight URLs", () => {
		expect(
			parseShareURL("https://www.snapchat.com/@spotlight/highlight/9e0f3c1d-2a4b-4c5d-8e9f-0a1b2c3d4e5f"),
		).toEqual({
			platform: "snapchat",
			owner: "spotlight",
			highlight: "9e0f3c1d-2a4b-4c5d-8e9f-0a1b2c3d4e5f",
		});
	});

	it("rejects non-post URLs and junk", () => {
		expect(parseShareURL("https://www.instagram.com/nasa/")).toBeNull();
		expect(parseShareURL("https://www.tiktok.com/@tiktok")).toBeNull();
		expect(parseShareURL("https://example.com/foo")).toBeNull();
		expect(parseShareURL("ftp://vt.tiktok.com/ZSx/")).toBeNull();
		expect(parseShareURL("not a url")).toBeNull();
		expect(parseShareURL("")).toBeNull();
	});

	it("tolerates scheme-less input", () => {
		expect(parseShareURL("www.instagram.com/p/ABC/")).toEqual({ platform: "instagram", post: "ABC" });
	});
});

describe("isSupportedShareHost", () => {
	it("accepts platform hosts including minified ones", () => {
		expect(isSupportedShareHost("https://vt.tiktok.com/ZS4Ng6129/")).toBe(true);
		expect(isSupportedShareHost("https://www.instagram.com/share/p/BAKO-f_Mje/")).toBe(true);
		expect(isSupportedShareHost("https://t.snapchat.com/AbCdEf")).toBe(true);
		expect(isSupportedShareHost("https://vs.co/AbCd123")).toBe(true);
	});

	it("rejects unknown hosts and junk", () => {
		expect(isSupportedShareHost("https://example.com/foo")).toBe(false);
		expect(isSupportedShareHost("hello world")).toBe(false);
		expect(isSupportedShareHost("")).toBe(false);
	});
});

describe("extractor field decoding", () => {
	it("decodes Instagram post fields", () => {
		expect(decodeInstagramPostField("https://www.instagram.com/p/ABC/?igsh=x")).toBe("ABC");
		expect(decodeInstagramPostField("ABC")).toBe("ABC");
		expect(decodeInstagramPostField("https://vt.tiktok.com/ZSx/")).toBe("https://vt.tiktok.com/ZSx/");
	});

	it("decodes highlight fields", () => {
		expect(decodeHighlightField("https://www.instagram.com/stories/highlights/17980123/")).toBe("17980123");
		expect(decodeHighlightField("17980123")).toBe("17980123");
	});

	it("decodes story owner fields", () => {
		expect(decodeStoryOwnerField("https://www.instagram.com/stories/nasa/123/")).toBe("nasa");
		expect(decodeStoryOwnerField("nasa")).toBe("nasa");
	});

	it("decodes TikTok owner/post fields", () => {
		expect(
			decodeTikTokFields({ owner: "https://www.tiktok.com/@tiktok/video/7106594312292453675", post: "" }),
		).toEqual({ owner: "tiktok", post: "7106594312292453675" });
		expect(decodeTikTokFields({ owner: "", post: "7106594312292453675" })).toEqual({
			owner: "",
			post: "7106594312292453675",
		});
	});

	it("decodes Threads owner/post fields", () => {
		expect(decodeThreadsFields({ owner: "", post: "https://www.threads.net/@nasa/post/C8xyz123" })).toEqual({
			owner: "nasa",
			post: "C8xyz123",
		});
	});

	it("decodes VSCO owner/post fields", () => {
		expect(
			decodeVSCOFields({
				owner: "producedbymeee",
				post: "https://vsco.co/producedbymeee/media/68755110232dc1dc6ad53c48",
			}),
		).toEqual({ owner: "producedbymeee", post: "68755110232dc1dc6ad53c48" });
	});

	it("decodes Snapchat owner/highlight fields", () => {
		expect(
			decodeSnapchatFields({ owner: "", highlight: "https://www.snapchat.com/@spotlight/highlight/9e0f" }),
		).toEqual({ owner: "spotlight", highlight: "9e0f" });
		expect(decodeSnapchatFields({ owner: "spotlight", highlight: "9e0f" })).toEqual({
			owner: "spotlight",
			highlight: "9e0f",
		});
	});
});
