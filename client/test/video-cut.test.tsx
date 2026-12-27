import { createRouterTransport } from "@connectrpc/connect";
import { TransportProvider } from "@connectrpc/connect-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PostType, RakerServer, type ScrapeResponse, type VideoSectionRequest } from "@/buf/raker/v1/raker_pb";
import { formatInputSeconds, formatSectionSeconds, VideoCutPreview } from "@/components/file-display";
import { Tabs } from "@/components/ui/tabs";

const post = { postType: PostType.TikTok, postOwner: "alice", post: "p1" } as ScrapeResponse;
const TEST_DURATION = 6;

type SectionSpy = ReturnType<typeof vi.fn<(req: VideoSectionRequest) => object>>;

function buildTree(
	trimSpy: SectionSpy,
	cutOutSpy: SectionSpy,
	queryClient: QueryClient,
	onCutChange: () => void,
	cacheBuster: number,
) {
	const transport = createRouterTransport(({ service }) => {
		service(RakerServer, { trimVideo: trimSpy, cutOutVideo: cutOutSpy });
	});
	return (
		<TransportProvider transport={transport}>
			<QueryClientProvider client={queryClient}>
				<Tabs value="cut">
					<VideoCutPreview
						username="alice"
						file="clip.mp4"
						post={post}
						onCutChange={onCutChange}
						cacheBuster={cacheBuster}
					/>
				</Tabs>
			</QueryClientProvider>
		</TransportProvider>
	);
}

function renderCut() {
	const trimSpy = vi.fn<(req: VideoSectionRequest) => object>(() => ({}));
	const cutOutSpy = vi.fn<(req: VideoSectionRequest) => object>(() => ({}));
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
	const onCutChange = vi.fn<() => void>();
	const utils = render(buildTree(trimSpy, cutOutSpy, queryClient, onCutChange, 1));
	const rerenderCut = (cacheBuster: number) =>
		utils.rerender(buildTree(trimSpy, cutOutSpy, queryClient, onCutChange, cacheBuster));
	return { ...utils, trimSpy, cutOutSpy, onCutChange, rerenderCut };
}

// jsdom never loads media, so stub the duration and the playback clock, then
// fire the metadata event VideoCutPreview listens to.
function loadVideo(container: HTMLElement) {
	const video = container.querySelector("video");
	if (!video) {
		throw new Error("VideoCutPreview video not found");
	}
	Object.defineProperty(video, "duration", { value: TEST_DURATION, configurable: true });
	Object.defineProperty(video, "currentTime", { value: 0, configurable: true, writable: true });
	fireEvent.loadedMetadata(video);
	return video;
}

function getThumbs(container: HTMLElement) {
	return Array.from(container.querySelectorAll<HTMLElement>('[data-slot="slider-thumb"]'));
}

// Base UI renders each thumb as a wrapper around a visually hidden native
// input[type=range] wired to onChange, so range changes are driven through it.
function setThumbValue(container: HTMLElement, thumbIndex: number, value: number) {
	const input = getThumbs(container)[thumbIndex]?.querySelector<HTMLInputElement>('input[type="range"]');
	if (!input) {
		throw new Error(`Slider thumb input ${thumbIndex} not found`);
	}
	fireEvent.change(input, { target: { value: String(value) } });
}

function getButton(name: RegExp) {
	return screen.getByRole("button", { name }) as HTMLButtonElement;
}

function sectionInput(container: HTMLElement, label: "Section start in seconds" | "Section end in seconds") {
	const input = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
	if (!input) {
		throw new Error(`${label} input not rendered`);
	}
	return input;
}

function selectedText(container: HTMLElement) {
	const row = container.querySelector<HTMLElement>(".section-readout");
	if (!row) {
		throw new Error("Section readout not rendered");
	}
	const last = row.lastElementChild;
	if (!last) {
		throw new Error("Selected span not rendered");
	}
	return last.textContent;
}

function lastRequest(spy: SectionSpy): VideoSectionRequest {
	return spy.mock.calls[spy.mock.calls.length - 1]![0];
}

describe("formatSectionSeconds", () => {
	it("formats seconds under a minute with one decimal", () => {
		expect(formatSectionSeconds(0)).toBe("0.0s");
		expect(formatSectionSeconds(6)).toBe("6.0s");
		expect(formatSectionSeconds(2.34)).toBe("2.3s");
	});

	it("formats a minute or more as M:SS.s", () => {
		expect(formatSectionSeconds(60)).toBe("1:00.0");
		expect(formatSectionSeconds(65.3)).toBe("1:05.3");
		expect(formatSectionSeconds(600)).toBe("10:00.0");
	});
});

describe("formatInputSeconds", () => {
	it("renders one decimal without a unit suffix", () => {
		expect(formatInputSeconds(0)).toBe("0.0");
		expect(formatInputSeconds(6)).toBe("6.0");
		expect(formatInputSeconds(0.30000000000000004)).toBe("0.3");
	});
});

describe("VideoCutPreview", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("renders no slider and disables both actions before the video metadata loads", () => {
		const { container } = renderCut();
		expect(container.querySelector('[data-slot="slider"]')).toBeNull();
		expect(getButton(/Keep Section/).disabled).toBe(true);
		expect(getButton(/Cut Out Section/).disabled).toBe(true);
	});

	it("starts with the full video selected, which disables both actions", () => {
		const { container } = renderCut();
		loadVideo(container);

		expect(getThumbs(container)).toHaveLength(2);
		expect(sectionInput(container, "Section start in seconds").value).toBe("0.0");
		expect(sectionInput(container, "Section end in seconds").value).toBe("6.0");
		expect(selectedText(container)).toBe("6.0s selected");
		expect(getButton(/Keep Section/).disabled).toBe(true);
		expect(getButton(/Cut Out Section/).disabled).toBe(true);
	});

	it("keeps a section: range change enables the action and sends the section", async () => {
		const { container, trimSpy, cutOutSpy, onCutChange } = renderCut();
		loadVideo(container);

		setThumbValue(container, 0, 0.1);
		expect(sectionInput(container, "Section start in seconds").value).toBe("0.1");
		expect(selectedText(container)).toBe("5.9s selected");
		expect(getButton(/Keep Section/).disabled).toBe(false);
		expect(getButton(/Cut Out Section/).disabled).toBe(false);

		fireEvent.click(getButton(/Keep Section/));
		await waitFor(() => {
			expect(onCutChange).toHaveBeenCalledTimes(1);
		});

		const request = lastRequest(trimSpy);
		expect(request.start).toBeCloseTo(0.1);
		expect(request.end).toBeCloseTo(6);
		expect(request.fileRequest).toMatchObject({
			file: "clip.mp4",
			postOwner: "alice",
			post: "p1",
			postType: PostType.TikTok,
		});
		expect(cutOutSpy).not.toHaveBeenCalled();
	});

	it("cuts out a section: moving the end thumb inwards enables the action and sends the section", async () => {
		const { container, trimSpy, cutOutSpy, onCutChange } = renderCut();
		loadVideo(container);

		setThumbValue(container, 1, 5.9);
		expect(sectionInput(container, "Section end in seconds").value).toBe("5.9");
		expect(getButton(/Cut Out Section/).disabled).toBe(false);

		fireEvent.click(getButton(/Cut Out Section/));
		await waitFor(() => {
			expect(onCutChange).toHaveBeenCalledTimes(1);
		});

		const request = lastRequest(cutOutSpy);
		expect(request.start).toBeCloseTo(0);
		expect(request.end).toBeCloseTo(5.9);
		expect(trimSpy).not.toHaveBeenCalled();
	});

	it("scrubs the preview video to the moved section edge", () => {
		const { container } = renderCut();
		const video = loadVideo(container);

		setThumbValue(container, 0, 0.2);
		expect(video.currentTime).toBeCloseTo(0.2);

		setThumbValue(container, 1, 5.9);
		// The end thumb scrubs to just before the section end.
		expect(video.currentTime).toBeCloseTo(5.8);
	});

	it("disables both actions again when the selection is shrunk back to the full video", () => {
		const { container } = renderCut();
		loadVideo(container);

		setThumbValue(container, 0, 0.1);
		expect(getButton(/Keep Section/).disabled).toBe(false);

		setThumbValue(container, 0, 0);
		expect(getButton(/Keep Section/).disabled).toBe(true);
		expect(getButton(/Cut Out Section/).disabled).toBe(true);
	});

	it("stays disabled when the video reports an unusable duration", () => {
		const { container } = renderCut();
		const video = container.querySelector("video");
		if (!video) {
			throw new Error("VideoCutPreview video not found");
		}
		Object.defineProperty(video, "duration", { value: Number.NaN, configurable: true });
		fireEvent.loadedMetadata(video);

		expect(container.querySelector('[data-slot="slider"]')).toBeNull();
		expect(getButton(/Keep Section/).disabled).toBe(true);
		expect(getButton(/Cut Out Section/).disabled).toBe(true);
	});

	it("resets the section when the cacheBuster changes (e.g. after a save)", () => {
		const { container, rerenderCut } = renderCut();
		loadVideo(container);
		setThumbValue(container, 0, 0.1);
		expect(sectionInput(container, "Section start in seconds").value).toBe("0.1");

		rerenderCut(2);
		expect(container.querySelector('[data-slot="slider"]')).toBeNull();
		expect(container.querySelector(".section-readout")).toBeNull();
		expect(getButton(/Keep Section/).disabled).toBe(true);

		// The metadata event fires again for the reloaded video.
		loadVideo(container);
		expect(sectionInput(container, "Section start in seconds").value).toBe("0.0");
		expect(sectionInput(container, "Section end in seconds").value).toBe("6.0");
		expect(selectedText(container)).toBe("6.0s selected");
	});

	it("stays open when the server rejects the cut", async () => {
		// Toaster.error logs the failure; silence it like the other suites do.
		const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const { container, cutOutSpy, onCutChange } = renderCut();
		cutOutSpy.mockImplementation(() => Promise.reject(new Error("rejected")));
		loadVideo(container);

		setThumbValue(container, 1, 5.9);
		fireEvent.click(getButton(/Cut Out Section/));

		await waitFor(() => {
			expect(cutOutSpy).toHaveBeenCalled();
		});
		expect(onCutChange).not.toHaveBeenCalled();
		// The rejection surfaced through the toast path instead of closing the editor.
		expect(consoleErrorSpy).toHaveBeenCalled();
	});

	it("commits a typed start on blur, scrubs to it, and sends it", async () => {
		const { container, trimSpy, onCutChange } = renderCut();
		const video = loadVideo(container);
		const start = sectionInput(container, "Section start in seconds");

		fireEvent.change(start, { target: { value: "2" } });
		fireEvent.blur(start);

		expect(start.value).toBe("2.0");
		expect(selectedText(container)).toBe("4.0s selected");
		expect(video.currentTime).toBeCloseTo(2);
		expect(getButton(/Keep Section/).disabled).toBe(false);

		fireEvent.click(getButton(/Keep Section/));
		await waitFor(() => {
			expect(onCutChange).toHaveBeenCalledTimes(1);
		});
		expect(lastRequest(trimSpy).start).toBeCloseTo(2);
		expect(lastRequest(trimSpy).end).toBeCloseTo(6);
	});

	it("commits a typed end on Enter without a manual blur", () => {
		const { container } = renderCut();
		loadVideo(container);
		const end = sectionInput(container, "Section end in seconds");

		fireEvent.change(end, { target: { value: "3.5" } });
		fireEvent.keyDown(end, { key: "Enter" });

		expect(end.value).toBe("3.5");
		expect(selectedText(container)).toBe("3.5s selected");
	});

	it("accepts a comma as the decimal separator", () => {
		const { container } = renderCut();
		loadVideo(container);
		const end = sectionInput(container, "Section end in seconds");

		fireEvent.change(end, { target: { value: "4,2" } });
		fireEvent.blur(end);

		expect(end.value).toBe("4.2");
		expect(selectedText(container)).toBe("4.2s selected");
	});

	it("clamps a typed end beyond the duration back to the video length", () => {
		const { container } = renderCut();
		loadVideo(container);
		setThumbValue(container, 0, 0.1);
		const end = sectionInput(container, "Section end in seconds");

		fireEvent.change(end, { target: { value: "100" } });
		fireEvent.blur(end);

		expect(end.value).toBe("6.0");
		expect(selectedText(container)).toBe("5.9s selected");
	});

	it("clamps a typed start past the section end down to one step before it", () => {
		const { container } = renderCut();
		loadVideo(container);
		setThumbValue(container, 1, 3);
		const start = sectionInput(container, "Section start in seconds");

		fireEvent.change(start, { target: { value: "5.5" } });
		fireEvent.blur(start);

		expect(start.value).toBe("2.9");
		expect(selectedText(container)).toBe("0.1s selected");
	});

	it("reverts an unparseable section input to the committed value", () => {
		const { container } = renderCut();
		loadVideo(container);
		setThumbValue(container, 0, 0.1);
		const start = sectionInput(container, "Section start in seconds");

		fireEvent.change(start, { target: { value: "not a number" } });
		fireEvent.blur(start);

		expect(start.value).toBe("0.1");
		expect(selectedText(container)).toBe("5.9s selected");
		expect(getButton(/Keep Section/).disabled).toBe(false);
	});

	it("reflects slider changes back into the section inputs", () => {
		const { container } = renderCut();
		loadVideo(container);

		setThumbValue(container, 0, 0.2);
		setThumbValue(container, 1, 5.7);

		expect(sectionInput(container, "Section start in seconds").value).toBe("0.2");
		expect(sectionInput(container, "Section end in seconds").value).toBe("5.7");
	});
});
