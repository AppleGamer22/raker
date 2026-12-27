import { createRouterTransport } from "@connectrpc/connect";
import { TransportProvider } from "@connectrpc/connect-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PostType, RakerServer, type ScrapeResponse, type VideoSectionRequest } from "@/buf/raker/v1/raker_pb";
import { formatSectionSeconds, VideoCutPreview } from "@/components/file-display";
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

function readout(container: HTMLElement) {
	const element = container.querySelector<HTMLElement>(".section-readout");
	if (!element) {
		throw new Error("Section readout not rendered");
	}
	return element.textContent;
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
		expect(readout(container)).toBe("0.0s – 6.0s · 6.0s selected");
		expect(getButton(/Keep Section/).disabled).toBe(true);
		expect(getButton(/Cut Out Section/).disabled).toBe(true);
	});

	it("keeps a section: range change enables the action and sends the section", async () => {
		const { container, trimSpy, cutOutSpy, onCutChange } = renderCut();
		loadVideo(container);

		setThumbValue(container, 0, 0.1);
		expect(readout(container)).toBe("0.1s – 6.0s · 5.9s selected");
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
		expect(readout(container)).toBe("0.0s – 5.9s · 5.9s selected");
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
		expect(readout(container)).toBe("0.1s – 6.0s · 5.9s selected");

		rerenderCut(2);
		expect(container.querySelector('[data-slot="slider"]')).toBeNull();
		expect(getButton(/Keep Section/).disabled).toBe(true);

		// The metadata event fires again for the reloaded video.
		loadVideo(container);
		expect(readout(container)).toBe("0.0s – 6.0s · 6.0s selected");
	});

	it("stays open when the server rejects the cut", async () => {
		const { container, cutOutSpy, onCutChange } = renderCut();
		cutOutSpy.mockImplementation(() => Promise.reject(new Error("rejected")));
		loadVideo(container);

		setThumbValue(container, 1, 5.9);
		fireEvent.click(getButton(/Cut Out Section/));

		await waitFor(() => {
			expect(cutOutSpy).toHaveBeenCalled();
		});
		expect(onCutChange).not.toHaveBeenCalled();
	});
});
