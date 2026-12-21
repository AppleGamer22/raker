import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError, createRouterTransport } from "@connectrpc/connect";
import { TransportProvider } from "@connectrpc/connect-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	PostType,
	RakerServer,
	ScrapeResponseSchema,
	type HistoryOwnersRequest,
	type RenamePostOwnerRequest,
	type ScrapeResponse,
} from "@/buf/raker/v1/raker_pb";
import { PostOwnerContextMenuContent } from "@/components/result";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { toast, Toaster } from "@/components/ui/toast";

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
	owners = [],
	onSearchOwners,
}: {
	result: ScrapeResponse;
	onRename: (req: RenamePostOwnerRequest) => void;
	owners?: { owner: string; type: PostType }[];
	onSearchOwners?: (req: HistoryOwnersRequest) => void;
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
			searchHistoryOwners(req) {
				onSearchOwners?.(req);
				return { owners };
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

function stubReload() {
	const reloadSpy = vi.fn<() => void>();
	vi.stubGlobal("location", { ...window.location, reload: reloadSpy });
	return reloadSpy;
}

function makeResult(overrides: MessageInitShape<typeof ScrapeResponseSchema> = {}): ScrapeResponse {
	return create(ScrapeResponseSchema, {
		postType: PostType.Instagram,
		postOwner: "old_owner",
		post: "post_123",
		postDate: timestampFromDate(new Date(2026, 0, 1)),
		files: ["a.jpg"],
		categories: [],
		incognito: false,
		issueLog: [],
		...overrides,
	});
}

async function openRenameDialog() {
	fireEvent.contextMenu(screen.getByText("owner-badge"));
	fireEvent.click(await screen.findByText("Rename Post Owner"));
	const input = await screen.findByLabelText("Post owner");
	fireEvent.change(input, { target: { value: "new_owner" } });
	return input;
}

describe("PostOwnerContextMenuContent rename flow", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("wires Rename Post Owner for the current post and reloads after confirmation", async () => {
		const calls: RenamePostOwnerRequest[] = [];
		const reloadSpy = stubReload();

		renderOwnerContextMenu({ result: makeResult(), onRename: (req) => calls.push(req) });

		await openRenameDialog();
		fireEvent.click(screen.getByRole("button", { name: "Save" }));

		fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));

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
		const reloadSpy = stubReload();

		renderOwnerContextMenu({
			result: makeResult({ postType: PostType.Threads, post: "post_456" }),
			onRename: (req) => calls.push(req),
		});

		await openRenameDialog();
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
			newOwner: "new_owner",
			updateAll: true,
		});
		expect(calls[0].post).toBeUndefined();
	});

	it("does not call rename when the edit dialog is canceled", async () => {
		const calls: RenamePostOwnerRequest[] = [];
		const reloadSpy = stubReload();

		renderOwnerContextMenu({ result: makeResult(), onRename: (req) => calls.push(req) });

		fireEvent.contextMenu(screen.getByText("owner-badge"));
		fireEvent.click(await screen.findByText("Rename Post Owner"));
		await screen.findByLabelText("Post owner");
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

		await waitFor(() => {
			expect(screen.queryByLabelText("Post owner")).toBeNull();
		});
		expect(calls).toHaveLength(0);
		expect(reloadSpy).not.toHaveBeenCalled();
	});

	it("does not call rename when the confirmation dialog is canceled", async () => {
		const calls: RenamePostOwnerRequest[] = [];
		const reloadSpy = stubReload();

		renderOwnerContextMenu({ result: makeResult(), onRename: (req) => calls.push(req) });

		await openRenameDialog();
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await screen.findByText("Are you sure?");
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

		await waitFor(() => {
			expect(screen.queryByText("Are you sure?")).toBeNull();
		});
		expect(calls).toHaveLength(0);
		expect(reloadSpy).not.toHaveBeenCalled();
	});

	it("does not call rename when the owner is unchanged", async () => {
		const calls: RenamePostOwnerRequest[] = [];
		const reloadSpy = stubReload();

		renderOwnerContextMenu({ result: makeResult(), onRename: (req) => calls.push(req) });

		fireEvent.contextMenu(screen.getByText("owner-badge"));
		fireEvent.click(await screen.findByText("Rename Post Owner"));
		const input = await screen.findByLabelText("Post owner");
		fireEvent.change(input, { target: { value: "old_owner" } });
		fireEvent.click(screen.getByRole("button", { name: "Save" }));

		expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
		expect(calls).toHaveLength(0);
		expect(reloadSpy).not.toHaveBeenCalled();
	});

	it("shows an error toast and does not reload when the rename request fails", async () => {
		const reloadSpy = stubReload();
		const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const toastAddSpy = vi.spyOn(toast, "add");
		const queryClient = new QueryClient({
			defaultOptions: {
				mutations: { retry: false },
				queries: { retry: false },
			},
		});
		const transport = createRouterTransport(({ service }) => {
			service(RakerServer, {
				renamePostOwner() {
					throw new ConnectError("rename failed", Code.Internal);
				},
				searchHistoryOwners() {
					return { owners: [] };
				},
			});
		});

		render(
			<TransportProvider transport={transport}>
				<QueryClientProvider client={queryClient}>
					<ContextMenu>
						<ContextMenuTrigger>
							<button type="button">owner-badge</button>
						</ContextMenuTrigger>
						<PostOwnerContextMenuContent result={makeResult()} categories={[]} exclusive={false} />
					</ContextMenu>
					<Toaster />
				</QueryClientProvider>
			</TransportProvider>,
		);

		await openRenameDialog();
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));

		await waitFor(() => {
			expect(toastAddSpy).toHaveBeenCalled();
		});
		// ConnectError messages survive the router transport verbatim; the client
		// prefixes internal codes with "[internal] ", matching what a real
		// connect-go server's errors look like in Toaster.error(err.message).
		const toastCall = toastAddSpy.mock.calls[0][0];
		expect(toastCall.type).toBe("error");
		expect(toastCall.description).toBe("[internal] rename failed");
		expect(toastCall.title).toBe("ConnectError");
		expect(consoleErrorSpy).toHaveBeenCalled();
		expect(reloadSpy).not.toHaveBeenCalled();
	});

	it("blocks submitting an empty owner", async () => {
		const calls: RenamePostOwnerRequest[] = [];
		const reloadSpy = stubReload();

		renderOwnerContextMenu({ result: makeResult(), onRename: (req) => calls.push(req) });

		fireEvent.contextMenu(screen.getByText("owner-badge"));
		fireEvent.click(await screen.findByText("Rename Post Owner"));
		const input = await screen.findByLabelText("Post owner");
		const removeBtn = document.querySelector<HTMLElement>('[data-slot="combobox-chip-remove"]');
		if (!removeBtn) {
			throw new Error("Combobox chip remove button not found");
		}
		fireEvent.click(removeBtn);

		await waitFor(() => {
			expect(document.querySelector('[data-slot="combobox-chip"]')).toBeNull();
		});
		fireEvent.blur(input);

		const saveButton = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
		expect(saveButton.disabled).toBe(true);
		fireEvent.click(saveButton);
		expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
		expect(calls).toHaveLength(0);
		expect(reloadSpy).not.toHaveBeenCalled();
	});

	it("trims whitespace from the new owner before sending the request", async () => {
		const calls: RenamePostOwnerRequest[] = [];
		const reloadSpy = stubReload();

		renderOwnerContextMenu({ result: makeResult(), onRename: (req) => calls.push(req) });

		fireEvent.contextMenu(screen.getByText("owner-badge"));
		fireEvent.click(await screen.findByText("Rename Post Owner"));
		const input = await screen.findByLabelText("Post owner");
		fireEvent.change(input, { target: { value: "  padded_owner  " } });
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));

		await waitFor(() => {
			expect(calls).toHaveLength(1);
		});
		expect(calls[0].newOwner).toBe("padded_owner");
		expect(reloadSpy).toHaveBeenCalledTimes(1);
	});

	it("hides the rename item when the post is missing or the type is unknown", async () => {
		const noPost = makeResult({ post: "" });
		renderOwnerContextMenu({ result: noPost, onRename: () => {} });
		fireEvent.contextMenu(screen.getByText("owner-badge"));
		expect(await screen.findByText("Copy")).toBeTruthy();
		expect(screen.queryByText("Rename Post Owner")).toBeNull();

		const unknownType = makeResult({ postType: -1 as unknown as PostType });
		renderOwnerContextMenu({ result: unknownType, onRename: () => {} });
		const badges = screen.getAllByText("owner-badge");
		fireEvent.contextMenu(badges[1]);
		expect(await screen.findAllByText("Copy")).toHaveLength(2);
		expect(screen.queryByText("Rename Post Owner")).toBeNull();
	});

	it("updates the dialog description when update all is toggled", async () => {
		renderOwnerContextMenu({ result: makeResult(), onRename: () => {} });

		await openRenameDialog();
		expect(await screen.findByText(/only update the owner for post/i)).toBeTruthy();
		expect(screen.getByText("post_123")).toBeTruthy();

		fireEvent.click(screen.getByRole("checkbox", { name: "Update all records for this owner" }));

		expect(await screen.findByText(/^all records$/)).toBeTruthy();
		expect(screen.getByText("old_owner")).toBeTruthy();
		expect(screen.queryByText("post_123")).toBeNull();
	});

	it("suggests existing owners for the result post type and renames to the picked suggestion", async () => {
		const calls: RenamePostOwnerRequest[] = [];
		const searchRequests: HistoryOwnersRequest[] = [];
		const reloadSpy = stubReload();

		renderOwnerContextMenu({
			result: makeResult(),
			onRename: (req) => calls.push(req),
			owners: [{ owner: "suggested_owner", type: PostType.Instagram }],
			onSearchOwners: (req) => searchRequests.push(req),
		});

		fireEvent.contextMenu(screen.getByText("owner-badge"));
		fireEvent.click(await screen.findByText("Rename Post Owner"));
		const input = await screen.findByLabelText("Post owner");
		fireEvent.change(input, { target: { value: "sugg" } });
		fireEvent.mouseDown(input);

		await waitFor(() => {
			expect(searchRequests).toHaveLength(1);
		});
		expect(searchRequests[0]).toMatchObject({
			owner: "sugg",
			types: [PostType.Instagram],
			categories: [],
			exclusive: false,
		});

		const popup = await screen.findByText("Post Owners");
		const listContainer = popup.closest('[data-slot="combobox-list"]') as HTMLElement;
		fireEvent.click(await within(listContainer).findByText("suggested_owner"));

		await waitFor(() => {
			expect(document.querySelector('[data-slot="combobox-chip"]')?.textContent).toContain("suggested_owner");
		});

		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));

		await waitFor(() => {
			expect(calls).toHaveLength(1);
			expect(reloadSpy).toHaveBeenCalledTimes(1);
		});
		expect(calls[0]).toMatchObject({
			type: PostType.Instagram,
			oldOwner: "old_owner",
			newOwner: "suggested_owner",
			post: "post_123",
			updateAll: false,
		});
	});
});
