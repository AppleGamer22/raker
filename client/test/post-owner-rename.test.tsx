import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError, createRouterTransport } from "@connectrpc/connect";
import { TransportProvider } from "@connectrpc/connect-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	PostType,
	RakerServer,
	ScrapeResponseSchema,
	type HistoryOwnersRequest,
	type RenamePostOwnerRequest,
	type ScrapeResponse,
} from "@/buf/raker/v1/raker_pb";
import type { OwnerPostType } from "@/components/post-owner-search-field";
import { applyPostOwnerRename, PostOwnerContextMenu, type PostOwnerRename } from "@/components/result";
import { toast, Toaster } from "@/components/ui/toast";
import { DemoModeProvider } from "@/hooks/demo-mode-provider";
import { UserProvider } from "@/hooks/user-provider";
import { applyPostOwnerRenameToHistories, HistoryCard, ownerChipsAfterPostOwnerRename } from "@/routes/history";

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
	onRenamed,
	renameGate,
	owners = [],
	onSearchOwners,
}: {
	result: ScrapeResponse;
	onRename: (req: RenamePostOwnerRequest) => void;
	onRenamed?: (rename: PostOwnerRename) => void | Promise<void>;
	renameGate?: Promise<unknown>;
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
			async renamePostOwner(req) {
				onRename(req);
				await renameGate;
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
				<PostOwnerContextMenu result={result} categories={[]} exclusive={false} onRenamed={onRenamed}>
					<button type="button">owner-badge</button>
				</PostOwnerContextMenu>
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

	it("wires Rename Post Owner for the current post and reports the rename without reloading", async () => {
		const calls: RenamePostOwnerRequest[] = [];
		const renames: PostOwnerRename[] = [];
		const reloadSpy = stubReload();

		renderOwnerContextMenu({
			result: makeResult(),
			onRename: (req) => calls.push(req),
			onRenamed: (rename) => {
				renames.push(rename);
			},
		});

		await openRenameDialog();
		fireEvent.click(screen.getByRole("button", { name: "Save" }));

		fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));

		await waitFor(() => {
			expect(calls).toHaveLength(1);
			expect(renames).toHaveLength(1);
		});

		expect(reloadSpy).not.toHaveBeenCalled();

		expect(calls[0]).toMatchObject({
			type: PostType.Instagram,
			oldOwner: "old_owner",
			newOwner: "new_owner",
			post: "post_123",
			updateAll: false,
		});
		expect(renames[0]).toEqual({
			type: PostType.Instagram,
			oldOwner: "old_owner",
			newOwner: "new_owner",
			post: "post_123",
			updateAll: false,
		});
	});

	it("keeps the popover visible with progress until the rename mutation and UI update finish", async () => {
		const calls: RenamePostOwnerRequest[] = [];
		const renames: PostOwnerRename[] = [];
		let resolveRename!: () => void;
		const renameGate = new Promise<void>((resolve) => {
			resolveRename = resolve;
		});

		renderOwnerContextMenu({
			result: makeResult(),
			onRename: (req) => calls.push(req),
			onRenamed: (rename) => {
				renames.push(rename);
			},
			renameGate,
		});

		await openRenameDialog();
		// The menu stays mounted behind the edit dialog after selecting Rename.
		expect(screen.getByText("Rename Post Owner")).toBeTruthy();
		expect(screen.queryByRole("progressbar")).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));

		await waitFor(() => {
			expect(calls).toHaveLength(1);
			expect(screen.getByRole("progressbar")).toBeTruthy();
			expect(screen.getByText("Rename Post Owner")).toBeTruthy();
			expect(renames).toHaveLength(0);
		});

		resolveRename();

		await waitFor(() => {
			expect(renames).toHaveLength(1);
			expect(screen.queryByRole("progressbar")).toBeNull();
			expect(screen.queryByText("Rename Post Owner")).toBeNull();
		});
	});

	it("keeps the popover visible with progress when the edit and confirm dialogs receive pointer presses", async () => {
		// Regression: a real pointer press on the modal edit/confirm dialogs is an
		// outside press for the context menu. The popover (and its progress bar)
		// must survive those presses and stay until the mutation finishes.
		const calls: RenamePostOwnerRequest[] = [];
		const renames: PostOwnerRename[] = [];
		let resolveRename!: () => void;
		const renameGate = new Promise<void>((resolve) => {
			resolveRename = resolve;
		});

		renderOwnerContextMenu({
			result: makeResult(),
			onRename: (req) => calls.push(req),
			onRenamed: (rename) => {
				renames.push(rename);
			},
			renameGate,
		});

		fireEvent.contextMenu(screen.getByText("owner-badge"));
		const renameItem = await screen.findByText("Rename Post Owner");
		fireEvent.pointerDown(renameItem);
		fireEvent.click(renameItem);

		const input = await screen.findByLabelText("Post owner");
		fireEvent.pointerDown(input);
		expect(screen.getByText("Rename Post Owner")).toBeTruthy();
		expect(screen.queryByRole("progressbar")).toBeNull();

		fireEvent.change(input, { target: { value: "new_owner" } });
		const saveButton = screen.getByRole("button", { name: "Save" });
		fireEvent.pointerDown(saveButton);
		fireEvent.click(saveButton);

		const confirmButton = await screen.findByRole("button", { name: "Confirm" });
		fireEvent.pointerDown(confirmButton);
		expect(screen.getByText("Rename Post Owner")).toBeTruthy();
		fireEvent.click(confirmButton);

		await waitFor(() => {
			expect(calls).toHaveLength(1);
			expect(screen.getByRole("progressbar")).toBeTruthy();
			expect(screen.getByText("Rename Post Owner")).toBeTruthy();
			expect(renames).toHaveLength(0);
		});

		resolveRename();

		await waitFor(() => {
			expect(renames).toHaveLength(1);
			expect(screen.queryByRole("progressbar")).toBeNull();
			expect(screen.queryByText("Rename Post Owner")).toBeNull();
		});
	});

	it("wires Rename Post Owner for all posts in the post type when updateAll is checked", async () => {
		const calls: RenamePostOwnerRequest[] = [];
		const renames: PostOwnerRename[] = [];
		const reloadSpy = stubReload();

		renderOwnerContextMenu({
			result: makeResult({ postType: PostType.Threads, post: "post_456" }),
			onRename: (req) => calls.push(req),
			onRenamed: (rename) => {
				renames.push(rename);
			},
		});

		await openRenameDialog();
		fireEvent.click(screen.getByRole("checkbox", { name: "Update all records for this owner" }));
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));

		await waitFor(() => {
			expect(calls).toHaveLength(1);
			expect(renames).toHaveLength(1);
		});

		expect(reloadSpy).not.toHaveBeenCalled();

		expect(calls[0]).toMatchObject({
			type: PostType.Threads,
			oldOwner: "old_owner",
			newOwner: "new_owner",
			updateAll: true,
		});
		expect(calls[0].post).toBeUndefined();
		expect(renames[0]).toEqual({
			type: PostType.Threads,
			oldOwner: "old_owner",
			newOwner: "new_owner",
			post: undefined,
			updateAll: true,
		});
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

	it("shows an error toast and does not report a rename when the rename request fails", async () => {
		const reloadSpy = stubReload();
		const renames: PostOwnerRename[] = [];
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
					<PostOwnerContextMenu
						result={makeResult()}
						categories={[]}
						exclusive={false}
						onRenamed={(rename) => {
							renames.push(rename);
						}}
					>
						<button type="button">owner-badge</button>
					</PostOwnerContextMenu>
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
		expect(renames).toHaveLength(0);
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
			// Deleting the chip leaves its text in the input for editing.
			expect((input as HTMLInputElement).value).toBe("old_owner");
		});

		// Clearing the leftover text blocks submission again.
		fireEvent.change(input, { target: { value: "" } });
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
		const renames: PostOwnerRename[] = [];
		const reloadSpy = stubReload();

		renderOwnerContextMenu({
			result: makeResult(),
			onRename: (req) => calls.push(req),
			onRenamed: (rename) => {
				renames.push(rename);
			},
		});

		fireEvent.contextMenu(screen.getByText("owner-badge"));
		fireEvent.click(await screen.findByText("Rename Post Owner"));
		const input = await screen.findByLabelText("Post owner");
		fireEvent.change(input, { target: { value: "  padded_owner  " } });
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));

		await waitFor(() => {
			expect(calls).toHaveLength(1);
			expect(renames).toHaveLength(1);
		});
		expect(calls[0].newOwner).toBe("padded_owner");
		expect(renames[0].newOwner).toBe("padded_owner");
		expect(reloadSpy).not.toHaveBeenCalled();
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
		const renames: PostOwnerRename[] = [];
		const reloadSpy = stubReload();

		renderOwnerContextMenu({
			result: makeResult(),
			onRename: (req) => calls.push(req),
			onRenamed: (rename) => {
				renames.push(rename);
			},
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
			expect(renames).toHaveLength(1);
		});
		expect(reloadSpy).not.toHaveBeenCalled();
		expect(calls[0]).toMatchObject({
			type: PostType.Instagram,
			oldOwner: "old_owner",
			newOwner: "suggested_owner",
			post: "post_123",
			updateAll: false,
		});
		expect(renames[0].newOwner).toBe("suggested_owner");
	});
});

describe("HistoryCard rename progress", () => {
	it("keeps the popover and progress visible while the history UI update runs, then shows the new owner", async () => {
		// Regression: the History list keys cards without the owner, so applying
		// the rename to the histories must not remount the card (which would
		// unmount the popover and its progress bar) while onRenamed is pending.
		localStorage.setItem("raker-ui-demo-mode", "true");
		try {
			const calls: RenamePostOwnerRequest[] = [];
			let resolveUiUpdate!: () => void;
			const uiUpdateGate = new Promise<void>((resolve) => {
				resolveUiUpdate = resolve;
			});
			const queryClient = new QueryClient({
				defaultOptions: {
					mutations: { retry: false },
					queries: { retry: false },
				},
			});
			const transport = createRouterTransport(({ service }) => {
				service(RakerServer, {
					async renamePostOwner(req) {
						calls.push(req);
						return {};
					},
					searchHistoryOwners() {
						return { owners: [] };
					},
				});
			});

			function Harness() {
				const [histories, setHistories] = useState<ScrapeResponse[]>([makeResult()]);
				return (
					<>
						{histories.map((history) => (
							<HistoryCard
								key={`${history.postType}-${history.post}`}
								history={history}
								username="tester"
								exclusive={false}
								linkTarget={undefined}
								onRenamed={async (rename) => {
									setHistories((previousHistories) =>
										applyPostOwnerRenameToHistories(previousHistories, rename),
									);
									await uiUpdateGate;
								}}
							/>
						))}
					</>
				);
			}

			render(
				<TransportProvider transport={transport}>
					<QueryClientProvider client={queryClient}>
						<DemoModeProvider>
							<UserProvider>
								<Harness />
								<Toaster />
							</UserProvider>
						</DemoModeProvider>
					</QueryClientProvider>
				</TransportProvider>,
			);

			fireEvent.contextMenu(screen.getByText("old_owner"));
			fireEvent.click(await screen.findByText("Rename Post Owner"));

			const input = await screen.findByLabelText("Post owner");
			fireEvent.pointerDown(input);
			fireEvent.change(input, { target: { value: "new_owner" } });
			const saveButton = screen.getByRole("button", { name: "Save" });
			fireEvent.pointerDown(saveButton);
			fireEvent.click(saveButton);
			const confirmButton = await screen.findByRole("button", { name: "Confirm" });
			fireEvent.pointerDown(confirmButton);
			fireEvent.click(confirmButton);

			// The mutation is done and the badge already shows the new owner, but
			// the UI update (onRenamed) is still running: popover + progress stay.
			await waitFor(() => {
				expect(calls).toHaveLength(1);
				expect(screen.getByText("new_owner")).toBeTruthy();
				expect(screen.getByRole("progressbar")).toBeTruthy();
				expect(screen.getByText("Rename Post Owner")).toBeTruthy();
			});
			expect(document.querySelector("img")?.getAttribute("src")).toContain("/new_owner/");

			resolveUiUpdate();

			await waitFor(() => {
				expect(screen.queryByRole("progressbar")).toBeNull();
				expect(screen.queryByText("Rename Post Owner")).toBeNull();
			});
			expect(screen.getByText("new_owner")).toBeTruthy();
		} finally {
			localStorage.removeItem("raker-ui-demo-mode");
		}
	});
});

describe("applying a rename to results", () => {
	const singleRename: PostOwnerRename = {
		type: PostType.Instagram,
		oldOwner: "old_owner",
		newOwner: "new_owner",
		post: "post_123",
		updateAll: false,
	};

	it("updates a single (extractor) result in place when owner and type match, and leaves non-matching results unchanged", () => {
		const result = makeResult();
		const renamed = applyPostOwnerRename(result, singleRename);
		expect(renamed?.postOwner).toBe("new_owner");
		expect(renamed?.post).toBe("post_123");
		expect(renamed?.files).toEqual(["a.jpg"]);

		const otherOwner = makeResult({ postOwner: "someone_else" });
		expect(applyPostOwnerRename(otherOwner, singleRename)).toBe(otherOwner);

		const otherType = makeResult({ postType: PostType.TikTok });
		expect(applyPostOwnerRename(otherType, singleRename)).toBe(otherType);

		expect(applyPostOwnerRename(null, singleRename)).toBeNull();
	});

	it("updates every matching history result for a rename-all, leaving other owners and types untouched", () => {
		const first = makeResult({ post: "post_1" });
		const second = makeResult({ post: "post_2" });
		const otherType = makeResult({ postType: PostType.TikTok, post: "post_3" });
		const otherOwner = makeResult({ postOwner: "someone_else", post: "post_4" });

		const renamed = applyPostOwnerRenameToHistories([first, second, otherType, otherOwner], {
			...singleRename,
			post: undefined,
			updateAll: true,
		});

		expect(renamed.map((history) => history.postOwner)).toEqual([
			"new_owner",
			"new_owner",
			"old_owner",
			"someone_else",
		]);
		expect(renamed[2]).toBe(otherType);
		expect(renamed[3]).toBe(otherOwner);
	});

	it("updates only the exact post for a single-item rename among histories", () => {
		const renamedPost = makeResult({ post: "post_123" });
		const sibling = makeResult({ post: "post_456" });

		const renamed = applyPostOwnerRenameToHistories([renamedPost, sibling], singleRename);

		expect(renamed.map((history) => history.postOwner)).toEqual(["new_owner", "old_owner"]);
		expect(renamed[1]).toBe(sibling);
	});
});

describe("owner filter chips after a rename", () => {
	const renameAll = (oldOwner: string, newOwner: string, type: PostType = PostType.Instagram): PostOwnerRename => ({
		type,
		oldOwner,
		newOwner,
		updateAll: true,
	});
	const renameSingle = (
		oldOwner: string,
		newOwner: string,
		type: PostType = PostType.Instagram,
	): PostOwnerRename => ({
		type,
		oldOwner,
		newOwner,
		post: "post_123",
		updateAll: false,
	});

	it("replaces only the exactly matching chip for a rename-all, leaving other types and the wildcard untouched", () => {
		const owners: OwnerPostType[] = [
			{ owner: "old_owner", type: PostType.Instagram },
			{ owner: "old_owner", type: PostType.TikTok },
			{ owner: "old_owner", type: -1 },
			{ owner: "other_owner", type: PostType.Instagram },
		];

		expect(ownerChipsAfterPostOwnerRename(owners, renameAll("old_owner", "new_owner"))).toEqual([
			{ owner: "new_owner", type: PostType.Instagram },
			{ owner: "old_owner", type: PostType.TikTok },
			{ owner: "old_owner", type: -1 },
			{ owner: "other_owner", type: PostType.Instagram },
		]);
	});

	it("adds the new owner chip for a single-item rename while keeping the old owner's chip", () => {
		const owners: OwnerPostType[] = [
			{ owner: "old_owner", type: PostType.Instagram },
			{ owner: "other_owner", type: PostType.TikTok },
		];

		expect(ownerChipsAfterPostOwnerRename(owners, renameSingle("old_owner", "new_owner"))).toEqual([
			{ owner: "old_owner", type: PostType.Instagram },
			{ owner: "other_owner", type: PostType.TikTok },
			{ owner: "new_owner", type: PostType.Instagram },
		]);
		expect(ownerChipsAfterPostOwnerRename([], renameSingle("old_owner", "new_owner"))).toEqual([
			{ owner: "new_owner", type: PostType.Instagram },
		]);
	});

	it("does not duplicate the new owner's chip when a single-item rename targets an owner already in the query", () => {
		const owners: OwnerPostType[] = [
			{ owner: "old_owner", type: PostType.Instagram },
			{ owner: "new_owner", type: PostType.Instagram },
		];

		expect(ownerChipsAfterPostOwnerRename(owners, renameSingle("old_owner", "new_owner"))).toEqual(owners);
	});

	it("removes duplicate badges when a rename-all collides with an existing chip, including after undoing it", () => {
		const owners: OwnerPostType[] = [
			{ owner: "old_owner", type: PostType.Instagram },
			{ owner: "new_owner", type: PostType.Instagram },
		];

		const renamed = ownerChipsAfterPostOwnerRename(owners, renameAll("old_owner", "new_owner"));
		expect(renamed).toEqual([{ owner: "new_owner", type: PostType.Instagram }]);

		// Undoing the rename-all must not leave duplicate old_owner badges behind.
		expect(ownerChipsAfterPostOwnerRename(renamed, renameAll("new_owner", "old_owner"))).toEqual([
			{ owner: "old_owner", type: PostType.Instagram },
		]);

		// A plain rename-all there and back also ends with a single, original chip.
		const roundTrip = ownerChipsAfterPostOwnerRename(
			ownerChipsAfterPostOwnerRename(
				[{ owner: "old_owner", type: PostType.Instagram }],
				renameAll("old_owner", "new_owner"),
			),
			renameAll("new_owner", "old_owner"),
		);
		expect(roundTrip).toEqual([{ owner: "old_owner", type: PostType.Instagram }]);
	});

	it("removes duplicate badges when a single-item rename is undone back to an owner still in the query", () => {
		const renamed = ownerChipsAfterPostOwnerRename(
			[{ owner: "old_owner", type: PostType.Instagram }],
			renameSingle("old_owner", "new_owner"),
		);
		expect(renamed).toEqual([
			{ owner: "old_owner", type: PostType.Instagram },
			{ owner: "new_owner", type: PostType.Instagram },
		]);

		const undone = ownerChipsAfterPostOwnerRename(renamed, renameSingle("new_owner", "old_owner"));
		expect(undone).toEqual([
			{ owner: "old_owner", type: PostType.Instagram },
			{ owner: "new_owner", type: PostType.Instagram },
		]);
		expect(undone.filter((chip) => chip.owner === "old_owner")).toHaveLength(1);
	});

	it("keeps the same owner on different types as distinct badges", () => {
		const owners: OwnerPostType[] = [
			{ owner: "new_owner", type: PostType.Instagram },
			{ owner: "new_owner", type: PostType.Story },
		];

		expect(ownerChipsAfterPostOwnerRename(owners, renameSingle("old_owner", "new_owner"))).toEqual(owners);
	});
});
