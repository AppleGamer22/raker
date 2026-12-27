import { useMutation } from "@connectrpc/connect-query";
import { Link, createFileRoute, stripSearchParams } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { z } from "zod";

import { resolveShareURL } from "@/buf/raker/v1/raker-RakerServer_connectquery";
import { Button } from "@/components/ui/button";
import { CardContent } from "@/components/ui/card";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Progress } from "@/components/ui/progress";
import { InstagramIcon } from "@/components/ui/svgs/instagram";
import { SnapchatIcon } from "@/components/ui/svgs/snapchat";
import { ThreadsIcon } from "@/components/ui/svgs/threads";
import { TikTokIcon } from "@/components/ui/svgs/tiktok";
import { VSCOIcon } from "@/components/ui/svgs/vsco";
import { useUser } from "@/hooks/user-provider";
import { extractSharedURL, isSupportedShareHost, parseShareURL } from "@/lib/share-url";

const shareSearchDefaults = {
	title: "",
	text: "",
	url: "",
};

export const shareSearchSchema = z.object({
	title: z.string().catch(shareSearchDefaults.title),
	text: z.string().catch(shareSearchDefaults.text),
	url: z.string().catch(shareSearchDefaults.url),
});

export const Route = createFileRoute("/share")({
	component: Share,
	search: {
		middlewares: [stripSearchParams(shareSearchDefaults)],
	},
	validateSearch: shareSearchSchema,
});

// The share target landing page: the operating system share sheet navigates
// here with the shared data as query parameters (see share_target in
// public/manifest.json). The shared link is decoded client-side into
// platform + user/post IDs, minified links are resolved server-side through
// ResolveShareURL, and the matching extractor page takes it from there.
function Share() {
	const { title, text, url } = Route.useSearch();
	const navigate = Route.useNavigate();
	const { username } = useUser();
	const { mutateAsync: resolveShare } = useMutation(resolveShareURL);
	const [resolutionFailure, setResolutionFailure] = useState<string | null>(null);

	const sharedURL = extractSharedURL({ title, text, url });

	useEffect(() => {
		if (username === null) {
			navigate({ to: "/", replace: true });
		}
	}, [navigate, username]);

	useEffect(() => {
		if (username === null || sharedURL === null) {
			return;
		}

		let cancelled = false;
		void (async () => {
			let parsed = parseShareURL(sharedURL);
			if (!parsed && isSupportedShareHost(sharedURL)) {
				try {
					const resolved = await resolveShare({ url: sharedURL });
					parsed = parseShareURL(resolved.url);
				} catch {
					if (!cancelled) {
						setResolutionFailure(`Could not resolve ${sharedURL}`);
					}
					return;
				}
			}

			if (cancelled) {
				return;
			}
			if (!parsed) {
				setResolutionFailure(`Could not find a post in ${sharedURL}`);
				return;
			}

			switch (parsed.platform) {
				case "instagram":
					await navigate({ to: "/instagram", search: { post: parsed.post, incognito: false } });
					break;
				case "highlight":
					await navigate({ to: "/highlight", search: { highlight: parsed.highlight } });
					break;
				case "story":
					await navigate({ to: "/story", search: { owner: parsed.owner } });
					break;
				case "tiktok":
					await navigate({
						to: "/tiktok",
						search: { owner: parsed.owner, post: parsed.post, incognito: false },
					});
					break;
				case "threads":
					await navigate({
						to: "/threads",
						search: { owner: parsed.owner, post: parsed.post, incognito: false },
					});
					break;
				case "vsco":
					await navigate({ to: "/vsco", search: { owner: parsed.owner, post: parsed.post } });
					break;
				case "snapchat":
					await navigate({ to: "/snapchat", search: { owner: parsed.owner, highlight: parsed.highlight } });
					break;
			}
		})();

		return () => {
			cancelled = true;
		};
	}, [navigate, resolveShare, sharedURL, username]);

	if (username === null) {
		return null;
	}

	const failure = resolutionFailure ?? (sharedURL === null ? "The shared content did not include a link." : null);

	if (failure !== null) {
		return (
			<CardContent>
				<FieldGroup>
					<Field>
						<FieldLabel>Shared content</FieldLabel>
						<FieldError>{failure}</FieldError>
					</Field>
					<Field>
						<FieldLabel>Pick an extractor to paste the link into</FieldLabel>
						<div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
							<Button render={<Link to="/instagram" search={{ post: "", incognito: false }} />}>
								<InstagramIcon className="h-4 w-4" /> Instagram
							</Button>
							<Button render={<Link to="/tiktok" search={{ owner: "", post: "", incognito: false }} />}>
								<TikTokIcon className="h-4 w-4" /> TikTok
							</Button>
							<Button render={<Link to="/threads" search={{ owner: "", post: "", incognito: false }} />}>
								<ThreadsIcon className="h-4 w-4" /> Threads
							</Button>
							<Button render={<Link to="/vsco" search={{ owner: "", post: "" }} />}>
								<VSCOIcon className="h-4 w-4" /> VSCO
							</Button>
							<Button render={<Link to="/snapchat" search={{ owner: "", highlight: "" }} />}>
								<SnapchatIcon className="h-4 w-4" /> Snapchat
							</Button>
						</div>
					</Field>
				</FieldGroup>
			</CardContent>
		);
	}

	return (
		<CardContent>
			<Progress value={null} />
		</CardContent>
	);
}
