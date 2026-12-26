export type SharePlatform = "instagram" | "highlight" | "story" | "tiktok" | "threads" | "vsco" | "snapchat";

export type ParsedShare =
	| { platform: "instagram"; post: string }
	| { platform: "highlight"; highlight: string }
	| { platform: "story"; owner: string }
	| { platform: "tiktok"; owner: string; post: string }
	| { platform: "threads"; owner: string; post: string }
	| { platform: "vsco"; owner: string; post: string }
	| { platform: "snapchat"; owner: string; highlight: string };

// Social media hosts whose post URLs raker can decode. Minified hosts
// (vm./vt./lite.tiktok.com, t.snapchat.com, instagram.com/share/...) are
// included: the client cannot follow their cross-origin redirects, so they
// are resolved server-side through the ResolveShareURL RPC.
const shareHosts = new Set([
	"instagram.com",
	"instagr.am",
	"tiktok.com",
	"m.tiktok.com",
	"vm.tiktok.com",
	"vt.tiktok.com",
	"lite.tiktok.com",
	"threads.com",
	"threads.net",
	"vs.co",
	"vsco.co",
	"snapchat.com",
	"t.snapchat.com",
]);

const schemePattern = /^[a-z][a-z0-9+.-]*:\/\//i;

// URL characters that usually terminate a link when it is embedded in text.
const sharedURLPattern = /https?:\/\/[^\s<>"')\]]+/i;

function toURL(raw: string): URL | null {
	const trimmed = raw.trim();
	if (!trimmed) {
		return null;
	}
	const candidate = schemePattern.test(trimmed) ? trimmed : `https://${trimmed}`;
	try {
		const url = new URL(candidate);
		if (url.protocol !== "https:" && url.protocol !== "http:") {
			return null;
		}
		return url;
	} catch {
		return null;
	}
}

function hostOf(url: URL): string {
	return url.hostname.toLowerCase().replace(/^www\./, "");
}

// extractSharedURL pulls the first link out of the data that an operating
// system share sheet delivered. Chrome on Android frequently leaves the url
// parameter empty and puts the link inside text (sometimes glued to a
// caption), so every parameter is scanned, in order of reliability.
export function extractSharedURL({ title, text, url }: { title?: string; text?: string; url?: string }): string | null {
	for (const candidate of [url, text, title]) {
		const match = candidate?.match(sharedURLPattern);
		if (match) {
			return match[0];
		}
	}
	return null;
}

// isSupportedShareHost reports whether raw points at a platform raker knows,
// even when the URL itself cannot be decoded client-side.
export function isSupportedShareHost(raw: string): boolean {
	const url = toURL(raw);
	return url !== null && shareHosts.has(hostOf(url));
}

function parseInstagram(segments: string[]): ParsedShare | null {
	// https://www.instagram.com/stories/highlights/ID[/...]
	if (segments[0] === "stories") {
		if (segments[1] === "highlights" || segments[1] === "highlight") {
			return segments[2] ? { platform: "highlight", highlight: segments[2] } : null;
		}
		if (segments[1] === "find" && segments[2] === "highlights") {
			return segments[3] ? { platform: "highlight", highlight: segments[3] } : null;
		}
		// https://www.instagram.com/stories/OWNER[/ID]
		return segments[1] ? { platform: "story", owner: segments[1] } : null;
	}
	// https://www.instagram.com/share[/p|/reel]/CODE: minified, the share
	// token is not the post shortcode, so it needs a server-side redirect.
	if (segments[0] === "share") {
		return null;
	}
	if ((segments[0] === "p" || segments[0] === "reel" || segments[0] === "tv") && segments[1]) {
		return { platform: "instagram", post: segments[1] };
	}
	// https://www.instagram.com/reels/CODE (but /reels/audio/ID is a sound page)
	if (segments[0] === "reels" && segments[1] && segments[1] !== "audio") {
		return { platform: "instagram", post: segments[1] };
	}
	// https://www.instagram.com/OWNER/reel/CODE or /OWNER/p/CODE
	if ((segments[1] === "reel" || segments[1] === "p") && segments[2]) {
		return { platform: "instagram", post: segments[2] };
	}
	return null;
}

function parseTikTokPath(segments: string[]): ParsedShare | null {
	// https://www.tiktok.com/t/CODE: minified
	if (segments[0] === "t") {
		return null;
	}
	// https://www.tiktok.com/@OWNER/video/ID, /@OWNER/photo/ID and the
	// handle-less /@/video/ID that short links redirect to.
	if (segments[0]?.startsWith("@") && (segments[1] === "video" || segments[1] === "photo") && segments[2]) {
		return { platform: "tiktok", owner: segments[0].slice(1), post: segments[2] };
	}
	return null;
}

function parseThreads(segments: string[]): ParsedShare | null {
	if (segments[0]?.startsWith("@") && segments[1] === "post" && segments[2]) {
		return { platform: "threads", owner: segments[0].slice(1), post: segments[2] };
	}
	return null;
}

function parseVSCO(segments: string[]): ParsedShare | null {
	// https://vsco.co/OWNER/media/ID and the older /OWNER/images/ID form
	if (segments[0] && (segments[1] === "media" || segments[1] === "images") && segments[2]) {
		return { platform: "vsco", owner: segments[0], post: segments[2] };
	}
	return null;
}

function parseSnapchat(segments: string[]): ParsedShare | null {
	if (segments[0]?.startsWith("@") && segments[1] === "highlight" && segments[2]) {
		return { platform: "snapchat", owner: segments[0].slice(1), highlight: segments[2] };
	}
	return null;
}

// parseShareURL decodes a social media post URL into the platform and the
// user/post IDs that the extractor pages expect. It returns null for URLs
// that are not post links (including minified share URLs, which must first
// be resolved server-side).
export function parseShareURL(raw: string): ParsedShare | null {
	const url = toURL(raw);
	if (url === null) {
		return null;
	}
	const host = hostOf(url);
	const segments = url.pathname.split("/").filter(Boolean);

	switch (host) {
		case "instagram.com":
		case "instagr.am":
			return parseInstagram(segments);
		case "tiktok.com":
			return parseTikTokPath(segments);
		case "m.tiktok.com":
			// https://m.tiktok.com/v/ID.html
			if (segments[0] === "v" && segments[1]) {
				return { platform: "tiktok", owner: "", post: segments[1].replace(/\.html?$/i, "") };
			}
			return null;
		case "vm.tiktok.com":
		case "vt.tiktok.com":
		case "lite.tiktok.com":
		case "t.snapchat.com":
		case "vs.co":
			return null;
		case "threads.com":
		case "threads.net":
			return parseThreads(segments);
		case "vsco.co":
			return parseVSCO(segments);
		case "snapchat.com":
			return parseSnapchat(segments);
		default:
			return null;
	}
}

// The remaining helpers decode pasted URLs for the platform-specific
// extractor forms: values that are not URLs for that platform pass through
// unchanged, so raw IDs keep working.

export function decodeInstagramPostField(value: string): string {
	const parsed = parseShareURL(value);
	return parsed?.platform === "instagram" ? parsed.post : value;
}

export function decodeHighlightField(value: string): string {
	const parsed = parseShareURL(value);
	return parsed?.platform === "highlight" ? parsed.highlight : value;
}

export function decodeStoryOwnerField(value: string): string {
	const parsed = parseShareURL(value);
	return parsed?.platform === "story" ? parsed.owner : value;
}

function decodeOwnerPostFields(
	platform: "tiktok" | "threads" | "vsco",
	fields: { owner: string; post: string },
): { owner: string; post: string } {
	const parsed = parseShareURL(fields.post) ?? parseShareURL(fields.owner);
	if (parsed?.platform === platform) {
		return { owner: parsed.owner, post: parsed.post };
	}
	return fields;
}

export function decodeTikTokFields(fields: { owner: string; post: string }): { owner: string; post: string } {
	return decodeOwnerPostFields("tiktok", fields);
}

export function decodeThreadsFields(fields: { owner: string; post: string }): { owner: string; post: string } {
	return decodeOwnerPostFields("threads", fields);
}

export function decodeVSCOFields(fields: { owner: string; post: string }): { owner: string; post: string } {
	return decodeOwnerPostFields("vsco", fields);
}

export function decodeSnapchatFields(fields: { owner: string; highlight: string }): {
	owner: string;
	highlight: string;
} {
	const parsed = parseShareURL(fields.highlight) ?? parseShareURL(fields.owner);
	if (parsed?.platform === "snapchat") {
		return { owner: parsed.owner, highlight: parsed.highlight };
	}
	return fields;
}
