import { create } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { createRouterTransport } from "@connectrpc/connect";
import { TransportProvider } from "@connectrpc/connect-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	PostType,
	RakerServer,
	ScrapeResponseSchema,
	type RenamePostOwnerRequest,
	type ScrapeResponse,
} from "@/buf/raker/v1/raker_pb";
import { PostOwnerContextMenuContent } from "@/components/result";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Toaster } from "@/components/ui/toast";

vi.mock("@tanstack/react-router", async () => {
	const actual = await vi.importActual<typeof import("@tanstack/react-router")>("@tanstack/react-router");
	return {
		...actual,
		Link: ({ children, to, ...props }: { children?: React.ReactNode; to?: string }) => (
			<a href={to ?? "#"} {...props}>
				{children}
			</a>
		),
	};
});

function renderOwnerContextMenu({
	result,
	onRename,
}: {
	result: ScrapeResponse;
	onRename: (req: RenamePostOwnerRequest) => void;
}) {
	const queryClient = new QueryClient({
		defaultOptions: {
			mutations: { retry: false },
			queries: { retry: false },
		},
	});
	const transport = createRouterTransport(({ service }) => {
		service(RakerServer, {
			renamePostOwner(req) {
				onRename(req);
				return {};
			},
		});
	});

	return render(
		<TransportProvider transport={transport}>
			<QueryClientProvider client={queryClient}>
				<ContextMenu>
					<ContextMenuTrigger>
						<button type="button">owner-badge</button>
					</ContextMenuTrigger>
					<PostOwnerContextMenuContent result={result} categories={[]} exclusive={false} />
				</ContextMenu>
				<Toaster />
			</QueryClientProvider>
		</TransportProvider>,
	);
}

describe("PostOwnerContextMenuContent rename flow", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("wires Rename Post Owner for the current post and reloads after confirmation", async () => {
		const calls: RenamePostOwnerRequest[] = [];
		const reloadSpy = vi.fn<() => void>();
		vi.stubGlobal("location", { ...window.location, reload: reloadSpy });

		const result = create(ScrapeResponseSchema, {
			postType: PostType.Instagram,
			postOwner: "old_owner",
			post: "post_123",
			postDate: timestampFromDate(new Date(2026, 0, 1)),
			files: ["a.jpg"],
			categories: [],
			incognito: false,
			issueLog: [],
		});

		renderOwnerContextMenu({ result, onRename: (req) => calls.push(req) });

		fireEvent.contextMenu(screen.getByText("owner-badge"));
		const renameItem = await screen.findByText("Rename Post Owner");
		fireEvent.click(renameItem);

		const input = await screen.findByLabelText("Post owner");
		fireEvent.change(input, { target: { value: "new_owner" } });
		fireEvent.click(screen.getByRole("button", { name: "Save" }));

		const confirmButton = await screen.findByRole("button", { name: "Confirm" });
		fireEvent.click(confirmButton);

		await waitFor(() => {
			expect(calls).toHaveLength(1);
			expect(reloadSpy).toHaveBeenCalledTimes(1);
		});

		expect(calls[0]).toMatchObject({
			type: PostType.Instagram,
			oldOwner: "old_owner",
			newOwner: "new_owner",
			post: "post_123",
			updateAll: false,
		});
	});

	it("wires Rename Post Owner for all posts in the post type when updateAll is checked", async () => {
		const calls: RenamePostOwnerRequest[] = [];
		const reloadSpy = vi.fn<() => void>();
		vi.stubGlobal("location", { ...window.location, reload: reloadSpy });

		const result = create(ScrapeResponseSchema, {
			postType: PostType.Threads,
			postOwner: "old_owner",
			post: "post_456",
			postDate: timestampFromDate(new Date(2026, 0, 1)),
			files: ["a.jpg"],
			categories: [],
			incognito: false,
			issueLog: [],
		});

		renderOwnerContextMenu({ result, onRename: (req) => calls.push(req) });

		fireEvent.contextMenu(screen.getByText("owner-badge"));
		fireEvent.click(await screen.findByText("Rename Post Owner"));

		const input = await screen.findByLabelText("Post owner");
		fireEvent.change(input, { target: { value: "merged_owner" } });
		fireEvent.click(screen.getByRole("checkbox", { name: "Update all records for this owner" }));
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));

		await waitFor(() => {
			expect(calls).toHaveLength(1);
			expect(reloadSpy).toHaveBeenCalledTimes(1);
		});

		expect(calls[0]).toMatchObject({
			type: PostType.Threads,
			oldOwner: "old_owner",
			newOwner: "merged_owner",
			updateAll: true,
		});
		expect(calls[0].post).toBeUndefined();
	});
});
