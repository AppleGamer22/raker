import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { createRouterTransport } from "@connectrpc/connect";
import { TransportProvider } from "@connectrpc/connect-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	PostType,
	RakerServer,
	ScrapeResponseSchema,
	type GetHistoryRequest,
	type HistoryRequest,
	type ScrapeResponse,
} from "@/buf/raker/v1/raker_pb";
import { DemoModeToggle } from "@/components/demo-mode-toggle";
import { Result } from "@/components/result";
import { Toaster } from "@/components/ui/toast";
import { DemoModeProvider, useDemoMode } from "@/hooks/demo-mode-provider";
import { UserProvider } from "@/hooks/user-provider";
import { HistorySearchForm } from "@/routes/history";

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

function setAuthCookie(username = "tester") {
	const header = btoa(JSON.stringify({ alg: "HS256", typ: "JWT" }));
	const payload = btoa(JSON.stringify({ username }));
	document.cookie = `jwt=${header}.${payload}.signature; path=/`;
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

function DemoToggle() {
	const { isDemoMode, setDemoMode } = useDemoMode();
	return (
		<button type="button" onClick={() => setDemoMode(!isDemoMode)}>
			{isDemoMode ? "demo-on" : "demo-off"}
		</button>
	);
}

function renderToggle(demoMode: boolean) {
	localStorage.setItem("raker-ui-demo-mode", demoMode ? "true" : "false");
	return render(
		<DemoModeProvider>
			<DemoModeToggle />
		</DemoModeProvider>,
	);
}

function renderResult({
	initialResult,
	demoMode,
	getHistoryRequests,
}: {
	initialResult: ScrapeResponse;
	demoMode: boolean;
	getHistoryRequests: GetHistoryRequest[];
}) {
	localStorage.setItem("raker-ui-demo-mode", demoMode ? "true" : "false");

	function Harness() {
		const [result, setResult] = useState<ScrapeResponse | null>(initialResult);
		if (result === null) return null;
		return <Result result={result} setResult={setResult} />;
	}

	const queryClient = new QueryClient({
		defaultOptions: {
			mutations: { retry: false },
			queries: { retry: false },
		},
	});
	const transport = createRouterTransport(({ service }) => {
		service(RakerServer, {
			getHistory(req) {
				getHistoryRequests.push(req);
				// The DB still holds the stored categories for this post.
				return makeResult({ categories: ["cats"] });
			},
			getUserCategories() {
				return { categories: ["cats", "dogs"] };
			},
		});
	});

	return render(
		<TransportProvider transport={transport}>
			<QueryClientProvider client={queryClient}>
				<DemoModeProvider>
					<UserProvider>
						<DemoToggle />
						<Harness />
						<Toaster />
					</UserProvider>
				</DemoModeProvider>
			</QueryClientProvider>
		</TransportProvider>,
	);
}

describe("DemoModeToggle confirmation pop-up", () => {
	afterEach(() => {
		localStorage.removeItem("raker-ui-demo-mode");
	});

	it("shows an interactive confirmation pop-up when demo mode is switched off, and turns demo mode off only after confirming", async () => {
		renderToggle(true);
		expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");

		// Trying to switch demo mode off opens the pop-up instead.
		fireEvent.click(screen.getByRole("switch"));
		expect(await screen.findByRole("alertdialog")).toBeTruthy();
		expect(screen.getByText("Are you sure?")).toBeTruthy();
		expect(screen.getByText("Are you sure you want to switch off demo mode?")).toBeTruthy();

		// Demo mode is still on while the pop-up is open. The modal pop-up hides
		// background content from the accessibility tree, hence hidden: true.
		expect(screen.getByRole("switch", { hidden: true }).getAttribute("aria-checked")).toBe("true");
		expect(localStorage.getItem("raker-ui-demo-mode")).toBe("true");

		// Confirming is interactive: it closes the pop-up and switches demo mode off.
		fireEvent.click(screen.getByRole("button", { name: "Confirm" }));

		await waitFor(() => {
			expect(screen.queryByRole("alertdialog")).toBeNull();
		});
		expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
		expect(localStorage.getItem("raker-ui-demo-mode")).toBe("false");
	});

	it("keeps demo mode on when the confirmation pop-up is canceled", async () => {
		renderToggle(true);

		fireEvent.click(screen.getByRole("switch"));
		expect(await screen.findByRole("alertdialog")).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

		await waitFor(() => {
			expect(screen.queryByRole("alertdialog")).toBeNull();
		});
		expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
		expect(localStorage.getItem("raker-ui-demo-mode")).toBe("true");
	});

	it("switches demo mode on immediately without showing the confirmation pop-up", () => {
		renderToggle(false);
		expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");

		fireEvent.click(screen.getByRole("switch"));

		expect(screen.queryByRole("alertdialog")).toBeNull();
		expect(screen.queryByText("Are you sure?")).toBeNull();
		expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
		expect(localStorage.getItem("raker-ui-demo-mode")).toBe("true");
	});
});

describe("Result demo mode categories refetch", () => {
	afterEach(() => {
		localStorage.removeItem("raker-ui-demo-mode");
	});

	it("refetches the post's categories when demo mode is disabled", async () => {
		// Regression: a result scraped in demo mode arrives with categories
		// stripped by the server, and the result is imperative submit state
		// (not a query), so disabling demo mode left the category form empty
		// and out of sync with the database.
		setAuthCookie();
		const getHistoryRequests: GetHistoryRequest[] = [];
		renderResult({
			initialResult: makeResult({ categories: [] }),
			demoMode: true,
			getHistoryRequests,
		});

		// While demo mode is on, the category form is hidden and nothing is fetched.
		expect(screen.queryByRole("button", { name: "Save Categories" })).toBeNull();
		expect(getHistoryRequests).toHaveLength(0);

		fireEvent.click(screen.getByRole("button", { name: "demo-on" }));

		await waitFor(() => {
			expect(getHistoryRequests).toHaveLength(1);
		});
		expect(getHistoryRequests[0]).toMatchObject({
			type: PostType.Instagram,
			owner: "old_owner",
			post: "post_123",
			demo: false,
		});

		// The refetched categories are merged into the result and reflected by
		// the now-visible category form.
		await waitFor(() => {
			expect(screen.getByRole("checkbox", { name: "cats" }).getAttribute("aria-checked")).toBe("true");
		});
		expect(screen.getByRole("checkbox", { name: "dogs" }).getAttribute("aria-checked")).toBe("false");
		expect(screen.getByRole("button", { name: "Save Categories" })).toBeTruthy();
	});

	it("does not refetch when demo mode is off from the start", async () => {
		setAuthCookie();
		const getHistoryRequests: GetHistoryRequest[] = [];
		renderResult({
			initialResult: makeResult({ categories: ["cats"] }),
			demoMode: false,
			getHistoryRequests,
		});

		expect(screen.getByRole("button", { name: "Save Categories" })).toBeTruthy();
		await waitFor(() => {
			// availableCategories resolved (the form renders its checkboxes).
			expect(screen.getByRole("checkbox", { name: "cats" })).toBeTruthy();
		});
		expect(getHistoryRequests).toHaveLength(0);
	});
});

describe("HistorySearchForm demo mode categories refetch", () => {
	afterEach(() => {
		localStorage.removeItem("raker-ui-demo-mode");
	});

	it("re-runs the search with the default non-demo categories when demo mode is disabled", async () => {
		// Regression: results searched in demo mode arrive with categories
		// stripped by the server, and with no category filter in the URL the
		// auto-submit effect's search key never changes, so disabling demo
		// mode left the cards' categories empty and out of sync with the
		// database. Undoing demo mode now injects the default non-demo
		// categories (the user's full category list) into the search, which
		// changes the search key and refetches the histories.
		setAuthCookie();
		const searchHistoryRequests: HistoryRequest[] = [];

		function Harness() {
			const [histories, setHistories] = useState<ScrapeResponse[]>([]);
			return (
				<>
					<DemoToggle />
					<HistorySearchForm dates={{ from: undefined, to: undefined }} setHistories={setHistories} />
					<ul data-testid="history-items">
						{histories.map((item) => (
							<li key={`${item.postType}-${item.post}`} data-testid="history-item">
								{item.postOwner}:{item.post}:{item.categories.join(",")}
							</li>
						))}
					</ul>
				</>
			);
		}

		const queryClient = new QueryClient({
			defaultOptions: {
				mutations: { retry: false },
				queries: { retry: false },
			},
		});
		const transport = createRouterTransport(({ service }) => {
			service(RakerServer, {
				searchHistory(req) {
					searchHistoryRequests.push(req);
					// Mirror the server: demo searches carry no categories.
					return { histories: [makeResult({ categories: req.demo ? [] : ["cats"] })], totalCount: 1n };
				},
				searchHistoryOwners() {
					return { owners: [] };
				},
				getUserCategories() {
					return { categories: ["cats", "dogs"] };
				},
			});
		});

		localStorage.setItem("raker-ui-demo-mode", "true");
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

		await waitFor(() => {
			expect(searchHistoryRequests).toHaveLength(1);
		});
		expect(searchHistoryRequests[0]).toMatchObject({ demo: true });
		await waitFor(() => {
			expect(screen.getByTestId("history-item").textContent).toBe("old_owner:post_123:");
		});

		fireEvent.click(screen.getByRole("button", { name: "demo-on" }));

		// The injected default non-demo categories change the search key, so
		// the auto-submit effect re-runs the search with demo off and returns
		// the stored categories.
		await waitFor(() => {
			expect(searchHistoryRequests).toHaveLength(2);
		});
		expect(searchHistoryRequests[1]).toMatchObject({
			demo: false,
			categories: ["cats", "dogs"],
			owners: [],
			page: 1n,
		});
		await waitFor(() => {
			expect(screen.getByTestId("history-item").textContent).toBe("old_owner:post_123:cats");
		});
	});

	it("re-runs the search when demo mode is disabled with Exclusive on and no categories selected", async () => {
		// Exclusive with an empty selection stays empty (uncategorized only)
		// instead of expanding to all categories, so undoing demo mode does
		// not change the category list by itself. The demo flag changing the
		// search key is what refetches the histories without demo stripping.
		setAuthCookie();
		const searchHistoryRequests: HistoryRequest[] = [];

		function Harness() {
			const [histories, setHistories] = useState<ScrapeResponse[]>([]);
			return (
				<>
					<DemoToggle />
					<HistorySearchForm
						dates={{ from: undefined, to: undefined }}
						exclusive
						setHistories={setHistories}
					/>
					<ul data-testid="history-items">
						{histories.map((item) => (
							<li key={`${item.postType}-${item.post}`} data-testid="history-item">
								{item.postOwner}:{item.post}:{item.categories.join(",")}
							</li>
						))}
					</ul>
				</>
			);
		}

		const queryClient = new QueryClient({
			defaultOptions: {
				mutations: { retry: false },
				queries: { retry: false },
			},
		});
		const transport = createRouterTransport(({ service }) => {
			service(RakerServer, {
				searchHistory(req) {
					searchHistoryRequests.push(req);
					// Mirror the server: demo searches carry no categories.
					return { histories: [makeResult({ categories: req.demo ? [] : ["cats"] })], totalCount: 1n };
				},
				searchHistoryOwners() {
					return { owners: [] };
				},
				getUserCategories() {
					return { categories: ["cats", "dogs"] };
				},
			});
		});

		localStorage.setItem("raker-ui-demo-mode", "true");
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

		await waitFor(() => {
			expect(searchHistoryRequests).toHaveLength(1);
		});
		expect(searchHistoryRequests[0]).toMatchObject({ demo: true, exclusive: true, categories: [] });
		await waitFor(() => {
			expect(screen.getByTestId("history-item").textContent).toBe("old_owner:post_123:");
		});

		fireEvent.click(screen.getByRole("button", { name: "demo-on" }));

		await waitFor(() => {
			expect(searchHistoryRequests).toHaveLength(2);
		});
		expect(searchHistoryRequests[1]).toMatchObject({ demo: false, exclusive: true, categories: [] });
		await waitFor(() => {
			expect(screen.getByTestId("history-item").textContent).toBe("old_owner:post_123:cats");
		});
	});
});
