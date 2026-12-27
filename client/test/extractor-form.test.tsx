import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { createRouterTransport } from "@connectrpc/connect";
import { TransportProvider } from "@connectrpc/connect-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { UseNavigateResult } from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import { type } from "arktype";

import "@/lib/arktype";

import { describe, expect, it, vi } from "vitest";

import { scrapeStory } from "@/buf/raker/v1/raker-RakerServer_connectquery";
import {
	PostType,
	RakerServer,
	ScrapeResponseSchema,
	type ScrapeResponse,
	type UnaryScrapeRequest,
} from "@/buf/raker/v1/raker_pb";
import { useExtractorForm } from "@/components/extractor-form";

vi.mock("@/hooks/user-provider", () => ({
	useUser: () => ({ username: "tester" }),
}));

const OWNER_URL = "https://www.instagram.com/stories/alice/123";
const RESULT_POST_ID = "9876543210";

function makeScrapeResponse(post: string): ScrapeResponse {
	return create(ScrapeResponseSchema, {
		postType: PostType.Story,
		postOwner: "alice",
		post,
		postDate: new Date(2026, 0, 1),
		files: ["a.jpg"],
		categories: [],
		incognito: false,
		issueLog: [],
	} as MessageInitShape<typeof ScrapeResponseSchema>);
}

const searchSchema = type({ owner: "string" });

function StoryHarness({
	navigate,
	buildSearch,
}: {
	navigate: UseNavigateResult<"/story">;
	buildSearch: (search: { owner: string }, result: ScrapeResponse) => { owner: string };
}) {
	const { form } = useExtractorForm({
		navigate,
		search: { owner: OWNER_URL },
		validators: {
			onChange: searchSchema,
			onSubmit: searchSchema.merge({ owner: type.string.atLeastLength(1, "story owner is required") }),
		},
		mutation: scrapeStory,
		autoSubmitWhen: ({ owner }) => owner.length > 0,
		buildMutationArgs: ({ owner }) => ({ post: owner }),
		buildSearch,
	});

	return (
		<form.Field name="owner">
			{(field) => (
				<input
					aria-label="owner"
					value={field.state.value}
					onChange={(e) => field.handleChange(e.target.value)}
				/>
			)}
		</form.Field>
	);
}

function renderStoryHarness(buildSearch: (search: { owner: string }, result: ScrapeResponse) => { owner: string }) {
	const navigate = vi.fn<() => Promise<void>>() as unknown as UseNavigateResult<"/story">;
	const scrapeRequests: UnaryScrapeRequest[] = [];

	const transport = createRouterTransport(({ service }) => {
		service(RakerServer, {
			scrapeStory(req) {
				scrapeRequests.push(req);
				return makeScrapeResponse(RESULT_POST_ID);
			},
		});
	});

	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});

	render(
		<TransportProvider transport={transport}>
			<QueryClientProvider client={queryClient}>
				<StoryHarness navigate={navigate} buildSearch={buildSearch} />
			</QueryClientProvider>
		</TransportProvider>,
	);

	return { navigate, scrapeRequests };
}

describe("useExtractorForm", () => {
	it("updates the owner field to the result post ID after a successful scrape (story)", async () => {
		// Mirrors story.tsx: the post-submit search maps the result back into the form.
		const { navigate, scrapeRequests } = renderStoryHarness((_, result) => ({ owner: result.post }));

		const ownerInput = screen.getByLabelText<HTMLInputElement>("owner");
		expect(ownerInput.value).toBe(OWNER_URL);

		await waitFor(() => {
			expect(scrapeRequests).toHaveLength(1);
		});
		expect(scrapeRequests[0]).toMatchObject({ post: OWNER_URL });

		// After the server response, the field shows the canonical post ID.
		await waitFor(() => {
			expect(ownerInput.value).toBe(RESULT_POST_ID);
		});
		expect(navigate).toHaveBeenCalledWith({ search: { owner: RESULT_POST_ID }, replace: true });
	});

	it("keeps echoing routes' fields unchanged after a successful scrape", async () => {
		// Mirrors instagram/highlight/snapchat/vsco/threads/tiktok: buildSearch echoes the input.
		const { navigate, scrapeRequests } = renderStoryHarness((search) => search);

		const ownerInput = screen.getByLabelText<HTMLInputElement>("owner");
		expect(ownerInput.value).toBe(OWNER_URL);

		await waitFor(() => {
			expect(scrapeRequests).toHaveLength(1);
		});
		await waitFor(() => {
			expect(navigate).toHaveBeenCalled();
		});

		expect(ownerInput.value).toBe(OWNER_URL);
	});
});
