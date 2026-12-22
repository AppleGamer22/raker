import { timestampDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError, createRouterTransport } from "@connectrpc/connect";
import { TransportProvider } from "@connectrpc/connect-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { PostType, RakerServer, type HistoryOwnersRequest, type HistoryOwnersResponse } from "@/buf/raker/v1/raker_pb";
import {
	PostOwnerSearchField,
	SinglePostOwnerSearchField,
	type OwnerPostType,
	type OwnerSearchQueryContext,
} from "@/components/post-owner-search-field";
import { toast, Toaster } from "@/components/ui/toast";

const mockOwners: { owner: string; type: PostType }[] = [
	{ owner: "alice_ig", type: PostType.Instagram },
	{ owner: "alice_ig", type: PostType.Story },
	{ owner: "alicia_th", type: PostType.Threads },
	{ owner: "bob_tt", type: PostType.TikTok },
];

function createOwnersServer({
	searchHistoryOwnersImpl,
}: {
	searchHistoryOwnersImpl?: (req: HistoryOwnersRequest) => Promise<HistoryOwnersResponse>;
} = {}) {
	const searchHistoryOwnersSpy = vi.fn<(req: HistoryOwnersRequest) => Promise<HistoryOwnersResponse>>(
		async (req: HistoryOwnersRequest) => {
			if (searchHistoryOwnersImpl) {
				return searchHistoryOwnersImpl(req);
			}
			const owners = mockOwners.filter(
				(item) =>
					(req.types.length === 0 || req.types.includes(item.type)) &&
					item.owner.toLowerCase().includes(req.owner.toLowerCase()),
			);
			return { owners } as HistoryOwnersResponse;
		},
	);

	const transport = createRouterTransport(({ service }) => {
		service(RakerServer, {
			searchHistoryOwners: searchHistoryOwnersSpy,
		});
	});

	return { transport, searchHistoryOwnersSpy };
}

function renderWithProviders(children: React.ReactNode, transport: ReturnType<typeof createOwnersServer>["transport"]) {
	const queryClient = new QueryClient({
		defaultOptions: {
			queries: { retry: false },
			mutations: { retry: false },
		},
	});

	return render(
		<TransportProvider transport={transport}>
			<QueryClientProvider client={queryClient}>
				{children}
				<Toaster />
			</QueryClientProvider>
		</TransportProvider>,
	);
}

function MultiHarness({
	initial = [],
	getQueryContext,
	demo,
}: {
	initial?: OwnerPostType[];
	getQueryContext: () => OwnerSearchQueryContext;
	demo?: boolean;
}) {
	const [value, setValue] = useState<OwnerPostType[]>(initial);

	return (
		<>
			<PostOwnerSearchField value={value} onChange={setValue} getQueryContext={getQueryContext} demo={demo} />
			<output data-testid="multi-value">{JSON.stringify(value)}</output>
		</>
	);
}

function SingleHarness({
	initial = "",
	initialType,
	getQueryContext,
	demo,
}: {
	initial?: string;
	initialType?: PostType | -1;
	getQueryContext: () => OwnerSearchQueryContext;
	demo?: boolean;
}) {
	const [value, setValue] = useState(initial);

	return (
		<>
			<SinglePostOwnerSearchField
				value={value}
				onChange={setValue}
				initialType={initialType}
				getQueryContext={getQueryContext}
				demo={demo}
			/>
			<output data-testid="single-value">{value}</output>
		</>
	);
}

function parsedMultiValue(): { owner: string; type: number }[] {
	const parsed = JSON.parse(screen.getByTestId("multi-value").textContent ?? "[]") as {
		owner: string;
		type: number;
	}[];
	// Server-returned owners are proto messages carrying an extra $typeName field.
	return parsed.map(({ owner, type }) => ({ owner, type }));
}

function typeInOwnerSearch(input: HTMLInputElement, value: string) {
	fireEvent.change(input, { target: { value } });
	if (value.length > 0) {
		fireEvent.mouseDown(input);
	}
}

const defaultContext: OwnerSearchQueryContext = {
	categories: ["travel"],
	exclusive: true,
	types: [PostType.Instagram, PostType.Story],
	dates: { from: new Date(2025, 2, 14), to: new Date(2025, 2, 21) },
	onlyWithCoordinates: false,
};

describe("PostOwnerSearchField (multiple)", () => {
	it("queries owners at four characters with the supplied context and adds and removes badges", async () => {
		const { transport, searchHistoryOwnersSpy } = createOwnersServer();
		renderWithProviders(<MultiHarness getQueryContext={() => defaultContext} />, transport);

		const ownerInput = screen.getByPlaceholderText<HTMLInputElement>("post owner search");

		typeInOwnerSearch(ownerInput, "ali");
		expect(searchHistoryOwnersSpy).not.toHaveBeenCalled();
		expect(await screen.findByText("Search Term")).toBeTruthy();

		typeInOwnerSearch(ownerInput, "alic");
		await waitFor(() => {
			expect(searchHistoryOwnersSpy).toHaveBeenCalledTimes(1);
		});

		const req = searchHistoryOwnersSpy.mock.calls[0]?.[0];
		expect(req).toMatchObject({
			owner: "alic",
			categories: ["travel"],
			exclusive: true,
			types: [PostType.Instagram, PostType.Story],
			onlyWithCoordinates: false,
			demo: false,
		});
		expect(timestampDate(req!.fromDate!)).toEqual(new Date(2025, 2, 14, 0, 0, 0, 0));
		expect(timestampDate(req!.toDate!)).toEqual(new Date(2025, 2, 21, 23, 59, 59, 999));

		const popup = await screen.findByText("Post Owners");
		const listContainer = popup.closest('[data-slot="combobox-list"]') as HTMLElement;
		const aliceOptions = await within(listContainer).findAllByText("alice_ig");
		expect(aliceOptions).toHaveLength(2);

		fireEvent.click(aliceOptions[0]!);

		await waitFor(() => {
			expect(parsedMultiValue()).toEqual([{ owner: "alice_ig", type: PostType.Instagram }]);
		});

		const removeBtn = document.querySelector<HTMLElement>('[data-slot="combobox-chip-remove"]');
		if (!removeBtn) {
			throw new Error("Combobox chip remove button not found");
		}
		fireEvent.click(removeBtn);

		await waitFor(() => {
			expect(parsedMultiValue()).toEqual([]);
			// Deleting a chip leaves its text in the input for editing.
			expect(ownerInput.value).toBe("alice_ig");
		});
	});

	it("restores the full removed chip text when Backspace deletes the chip", async () => {
		const { transport } = createOwnersServer();
		renderWithProviders(
			<MultiHarness
				initial={[{ owner: "alice_ig", type: PostType.Instagram }]}
				getQueryContext={() => defaultContext}
			/>,
			transport,
		);

		const ownerInput = screen.getByPlaceholderText<HTMLInputElement>("post owner search");
		expect(ownerInput.value).toBe("");

		// Preventing the Backspace default is essential: otherwise the browser
		// applies it to the owner text restored during this same keydown.
		const notPrevented = fireEvent.keyDown(ownerInput, { key: "Backspace" });
		expect(notPrevented).toBe(false);

		await waitFor(() => {
			expect(parsedMultiValue()).toEqual([]);
			expect(ownerInput.value).toBe("alice_ig");
		});
	});

	it("adds the raw typed search term as a badge with type -1 and does not offer it again once selected", async () => {
		const { transport, searchHistoryOwnersSpy } = createOwnersServer();
		renderWithProviders(<MultiHarness getQueryContext={() => defaultContext} />, transport);

		const ownerInput = screen.getByPlaceholderText<HTMLInputElement>("post owner search");
		typeInOwnerSearch(ownerInput, "bob_tt");

		const searchTermGroupLabel = await screen.findByText("Search Term");
		const searchTermGroup = searchTermGroupLabel.closest('[data-slot="combobox-group"]') as HTMLElement;
		fireEvent.click(within(searchTermGroup).getByText("bob_tt"));

		await waitFor(() => {
			expect(parsedMultiValue()).toEqual([{ owner: "bob_tt", type: -1 }]);
		});

		typeInOwnerSearch(ownerInput, "bob_tt");
		await waitFor(() => {
			expect(searchHistoryOwnersSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
			expect(screen.queryByText("Search Term")).toBeNull();
		});
	});
});

describe("SinglePostOwnerSearchField", () => {
	it("shows the initial owner as one badge, replaces it with a picked suggestion, and keeps the removed chip's text for editing", async () => {
		const { transport, searchHistoryOwnersSpy } = createOwnersServer();
		renderWithProviders(
			<SingleHarness
				initial="old_owner"
				initialType={PostType.Instagram}
				getQueryContext={() => ({ categories: [], exclusive: false, types: [PostType.Instagram] })}
			/>,
			transport,
		);

		expect(document.querySelector('[data-slot="combobox-chip"]')?.textContent).toContain("old_owner");
		expect(screen.getByTestId("single-value").textContent).toBe("old_owner");

		const ownerInput = screen.getByPlaceholderText<HTMLInputElement>("post owner search");
		typeInOwnerSearch(ownerInput, "alic");

		await waitFor(() => {
			expect(searchHistoryOwnersSpy).toHaveBeenCalledTimes(1);
		});
		expect(searchHistoryOwnersSpy.mock.calls[0]?.[0]).toMatchObject({
			owner: "alic",
			types: [PostType.Instagram],
			categories: [],
			exclusive: false,
		});
		// Typing emits the free text immediately and drops the previous badge.
		expect(screen.getByTestId("single-value").textContent).toBe("alic");
		expect(document.querySelector('[data-slot="combobox-chip"]')).toBeNull();

		const popup = await screen.findByText("Post Owners");
		const listContainer = popup.closest('[data-slot="combobox-list"]') as HTMLElement;
		fireEvent.click(await within(listContainer).findByText("alice_ig"));

		await waitFor(() => {
			expect(screen.getByTestId("single-value").textContent).toBe("alice_ig");
			expect(document.querySelector('[data-slot="combobox-chip"]')?.textContent).toContain("alice_ig");
		});

		const removeBtn = document.querySelector<HTMLElement>('[data-slot="combobox-chip-remove"]');
		if (!removeBtn) {
			throw new Error("Combobox chip remove button not found");
		}
		fireEvent.click(removeBtn);

		await waitFor(() => {
			// Deleting the chip leaves its text in the input so the owner can be edited.
			expect(screen.getByTestId("single-value").textContent).toBe("alice_ig");
			expect(ownerInput.value).toBe("alice_ig");
			expect(document.querySelector('[data-slot="combobox-chip"]')).toBeNull();
		});
	});

	it("emits free text without picking a suggestion and forwards the demo flag and context", async () => {
		const { transport, searchHistoryOwnersSpy } = createOwnersServer();
		renderWithProviders(
			<SingleHarness
				getQueryContext={() => ({ categories: [], exclusive: false, types: [PostType.TikTok] })}
				demo
			/>,
			transport,
		);

		const ownerInput = screen.getByPlaceholderText<HTMLInputElement>("post owner search");
		typeInOwnerSearch(ownerInput, "new_owner");

		await waitFor(() => {
			expect(searchHistoryOwnersSpy).toHaveBeenCalledTimes(1);
		});
		expect(searchHistoryOwnersSpy.mock.calls[0]?.[0]).toMatchObject({
			owner: "new_",
			types: [PostType.TikTok],
			demo: true,
		});
		expect(screen.getByTestId("single-value").textContent).toBe("new_owner");
	});

	it("toasts when the owners query fails and keeps the typed free text", async () => {
		const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const toastAddSpy = vi.spyOn(toast, "add");

		try {
			const { transport, searchHistoryOwnersSpy } = createOwnersServer({
				searchHistoryOwnersImpl: async () => {
					throw new ConnectError("owners unavailable", Code.Internal);
				},
			});
			renderWithProviders(
				<SingleHarness
					getQueryContext={() => ({ categories: [], exclusive: false, types: [PostType.Instagram] })}
				/>,
				transport,
			);

			const ownerInput = screen.getByPlaceholderText<HTMLInputElement>("post owner search");
			typeInOwnerSearch(ownerInput, "bob_tt");

			await waitFor(() => {
				expect(searchHistoryOwnersSpy).toHaveBeenCalledTimes(1);
				expect(toastAddSpy).toHaveBeenCalled();
			});
			expect(screen.getByTestId("single-value").textContent).toBe("bob_tt");
			expect(await screen.findByText("Search Term")).toBeTruthy();
		} finally {
			consoleErrorSpy.mockRestore();
		}
	});
});
