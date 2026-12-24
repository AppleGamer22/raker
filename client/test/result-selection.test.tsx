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
	type RemoveFilesRequest,
	type ScrapeResponse,
} from "@/buf/raker/v1/raker_pb";
import { Result } from "@/components/result";
import { DemoModeProvider } from "@/hooks/demo-mode-provider";
import { UserProvider } from "@/hooks/user-provider";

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
		postOwner: "alice",
		post: "post_123",
		postDate: timestampFromDate(new Date(2026, 0, 1)),
		files: ["a.jpg", "b.jpg", "c.jpg"],
		categories: [],
		incognito: false,
		issueLog: [],
		...overrides,
	});
}

function renderResult(initialResult: ScrapeResponse) {
	// Demo mode keeps the category form out of the DOM; the selection UI is unaffected.
	localStorage.setItem("raker-ui-demo-mode", "true");

	function Harness() {
		const [result, setResult] = useState<ScrapeResponse | null>(initialResult);
		if (result === null) return null;
		return <Result result={result} setResult={setResult} />;
	}

	const removeFilesRequests: RemoveFilesRequest[] = [];
	const queryClient = new QueryClient({
		defaultOptions: {
			mutations: { retry: false },
			queries: { retry: false },
		},
	});
	const transport = createRouterTransport(({ service }) => {
		service(RakerServer, {
			removeFiles(req) {
				removeFilesRequests.push(req);
				const remaining = initialResult.files.filter((file) => !req.paths.includes(file));
				return makeResult({ files: remaining });
			},
		});
	});

	const view = render(
		<TransportProvider transport={transport}>
			<QueryClientProvider client={queryClient}>
				<DemoModeProvider>
					<UserProvider>
						<Harness />
					</UserProvider>
				</DemoModeProvider>
			</QueryClientProvider>
		</TransportProvider>,
	);

	return { ...view, removeFilesRequests };
}

function fileCheckbox(file: string) {
	// The label flips between "Select <file>" and "Deselect <file>" as the
	// selection changes, so try both and let the caller pick the right state.
	return (
		screen.queryByRole("checkbox", { name: `Select ${file}` }) ??
		screen.getByRole("checkbox", { name: `Deselect ${file}` })
	);
}

function isFileSelected(file: string): boolean {
	const checkbox = screen.queryByRole("checkbox", { name: `Deselect ${file}` });
	return checkbox !== null;
}

function batchDeleteButton() {
	// The batch delete button's name is "Delete <count>", distinct from the
	// per-file "Delete <file>.jpg" buttons and the dialog's plain "Delete".
	return screen.queryByRole("button", { name: /^Delete \d+$/ });
}

describe("Result multi-file selection", () => {
	afterEach(() => {
		localStorage.removeItem("raker-ui-demo-mode");
	});

	it("renders one checkbox per file, none selected initially", () => {
		setAuthCookie();
		renderResult(makeResult());

		expect(fileCheckbox("a.jpg")).toBeTruthy();
		expect(fileCheckbox("b.jpg")).toBeTruthy();
		expect(fileCheckbox("c.jpg")).toBeTruthy();
		expect(isFileSelected("a.jpg")).toBe(false);
		expect(isFileSelected("b.jpg")).toBe(false);
		expect(isFileSelected("c.jpg")).toBe(false);
		expect(batchDeleteButton()).toBeNull();
	});

	it("clicking a checkbox selects the file and shows the batch delete count", () => {
		setAuthCookie();
		renderResult(makeResult());

		fireEvent.click(screen.getByRole("checkbox", { name: "Select a.jpg" }));

		expect(isFileSelected("a.jpg")).toBe(true);
		expect(isFileSelected("b.jpg")).toBe(false);
		expect(batchDeleteButton()).toBeTruthy();
		expect(batchDeleteButton()?.textContent).toBe("Delete 1");
	});

	it("clicking a selected checkbox again deselects it and hides the batch delete button", () => {
		setAuthCookie();
		renderResult(makeResult());

		const checkbox = screen.getByRole("checkbox", { name: "Select a.jpg" });
		fireEvent.click(checkbox);
		expect(batchDeleteButton()?.textContent).toBe("Delete 1");

		// After selection the same checkbox is now labelled "Deselect a.jpg".
		fireEvent.click(screen.getByRole("checkbox", { name: "Deselect a.jpg" }));

		expect(isFileSelected("a.jpg")).toBe(false);
		expect(batchDeleteButton()).toBeNull();
	});

	it("ctrl+click toggles individual files while keeping the rest of the selection", () => {
		setAuthCookie();
		renderResult(makeResult());

		fireEvent.click(screen.getByRole("checkbox", { name: "Select a.jpg" }));
		fireEvent.click(screen.getByRole("checkbox", { name: "Select b.jpg" }), { ctrlKey: true });
		expect(isFileSelected("a.jpg")).toBe(true);
		expect(isFileSelected("b.jpg")).toBe(true);
		expect(batchDeleteButton()?.textContent).toBe("Delete 2");

		// Ctrl+clicking a selected file only removes that one.
		fireEvent.click(screen.getByRole("checkbox", { name: "Deselect a.jpg" }), { ctrlKey: true });
		expect(isFileSelected("a.jpg")).toBe(false);
		expect(isFileSelected("b.jpg")).toBe(true);
		expect(isFileSelected("c.jpg")).toBe(false);
		expect(batchDeleteButton()?.textContent).toBe("Delete 1");
	});

	it("shift+click selects the range from the anchor and keeps it on repeat clicks", () => {
		setAuthCookie();
		renderResult(makeResult());

		// Anchor on the first file...
		fireEvent.click(screen.getByRole("checkbox", { name: "Select a.jpg" }));
		// ...then shift+click the last one: the whole range becomes selected.
		fireEvent.click(screen.getByRole("checkbox", { name: "Select c.jpg" }), { shiftKey: true });
		expect(isFileSelected("a.jpg")).toBe(true);
		expect(isFileSelected("b.jpg")).toBe(true);
		expect(isFileSelected("c.jpg")).toBe(true);
		expect(batchDeleteButton()?.textContent).toBe("Delete 3");

		// Repeating the same shift+click must not duplicate or drop anything.
		fireEvent.click(screen.getByRole("checkbox", { name: "Deselect c.jpg" }), { shiftKey: true });
		expect(isFileSelected("a.jpg")).toBe(true);
		expect(isFileSelected("b.jpg")).toBe(true);
		expect(isFileSelected("c.jpg")).toBe(true);
		expect(batchDeleteButton()?.textContent).toBe("Delete 3");
	});

	it("shift+clicking a second group keeps the first group selected", () => {
		setAuthCookie();
		renderResult(makeResult({ files: ["a.jpg", "b.jpg", "c.jpg", "d.jpg", "e.jpg", "f.jpg", "g.jpg"] }));

		// First group: a–c.
		fireEvent.click(screen.getByRole("checkbox", { name: "Select a.jpg" }));
		fireEvent.click(screen.getByRole("checkbox", { name: "Select c.jpg" }), { shiftKey: true });
		expect(batchDeleteButton()?.textContent).toBe("Delete 3");

		// A plain click starts a new group at e...
		fireEvent.click(screen.getByRole("checkbox", { name: "Select e.jpg" }));
		// ...and shift+clicking g adds the e–g group without erasing a–c.
		fireEvent.click(screen.getByRole("checkbox", { name: "Select g.jpg" }), { shiftKey: true });
		expect(isFileSelected("a.jpg")).toBe(true);
		expect(isFileSelected("b.jpg")).toBe(true);
		expect(isFileSelected("c.jpg")).toBe(true);
		expect(isFileSelected("d.jpg")).toBe(false);
		expect(isFileSelected("e.jpg")).toBe(true);
		expect(isFileSelected("f.jpg")).toBe(true);
		expect(isFileSelected("g.jpg")).toBe(true);
		expect(batchDeleteButton()?.textContent).toBe("Delete 6");

		// The anchor is now e, so shift+clicking b selects the b–e range on
		// top of what is already selected: the union spans both groups and
		// nothing gets erased.
		fireEvent.click(screen.getByRole("checkbox", { name: "Deselect b.jpg" }), { shiftKey: true });
		expect(isFileSelected("a.jpg")).toBe(true);
		expect(isFileSelected("d.jpg")).toBe(true);
		expect(batchDeleteButton()?.textContent).toBe("Delete 7");
	});

	it("Escape clears the whole selection", () => {
		setAuthCookie();
		renderResult(makeResult());

		fireEvent.click(screen.getByRole("checkbox", { name: "Select a.jpg" }));
		fireEvent.click(screen.getByRole("checkbox", { name: "Select b.jpg" }), { ctrlKey: true });
		expect(batchDeleteButton()?.textContent).toBe("Delete 2");

		fireEvent.keyDown(window, { key: "Escape" });

		expect(isFileSelected("a.jpg")).toBe(false);
		expect(isFileSelected("b.jpg")).toBe(false);
		expect(isFileSelected("c.jpg")).toBe(false);
		expect(batchDeleteButton()).toBeNull();
	});

	it("deleting the selected files sends exactly those paths and resets the selection", async () => {
		setAuthCookie();
		const { removeFilesRequests } = renderResult(makeResult());

		fireEvent.click(screen.getByRole("checkbox", { name: "Select b.jpg" }));
		fireEvent.click(screen.getByRole("checkbox", { name: "Select c.jpg" }), { ctrlKey: true });
		expect(batchDeleteButton()?.textContent).toBe("Delete 2");

		fireEvent.click(screen.getByRole("button", { name: "Delete 2" }));

		// The confirmation dialog describes the batch before anything is sent.
		await waitFor(() => {
			expect(screen.getByText("Delete Files")).toBeTruthy();
		});
		expect(screen.getByText("Delete 2 files? This cannot be undone.")).toBeTruthy();
		expect(removeFilesRequests).toHaveLength(0);

		fireEvent.click(screen.getByRole("button", { name: "Delete" }));

		await waitFor(() => {
			expect(removeFilesRequests).toHaveLength(1);
		});
		expect(removeFilesRequests[0]).toMatchObject({
			type: PostType.Instagram,
			owner: "alice",
			post: "post_123",
			paths: ["b.jpg", "c.jpg"],
			demo: true,
		});

		// The result is replaced with the server response: b and c are gone,
		// a remains, and the selection (and its batch button) is reset.
		await waitFor(() => {
			expect(screen.queryByRole("checkbox", { name: "Select b.jpg" })).toBeNull();
		});
		expect(screen.queryByRole("checkbox", { name: "Select c.jpg" })).toBeNull();
		expect(screen.getByRole("checkbox", { name: "Select a.jpg" })).toBeTruthy();
		expect(batchDeleteButton()).toBeNull();
	});
});
