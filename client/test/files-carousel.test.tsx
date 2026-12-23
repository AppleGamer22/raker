import { createRouterTransport } from "@connectrpc/connect";
import { TransportProvider } from "@connectrpc/connect-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { PostType, type ScrapeResponse } from "@/buf/raker/v1/raker_pb";
import { FilesCarousel } from "@/components/file-display";

vi.mock("@mediapipe/tasks-vision", () => ({
	FilesetResolver: {
		forVisionTasks: vi.fn<() => Promise<object>>(async () => ({})),
	},
	ObjectDetector: {
		createFromOptions: vi.fn<() => Promise<object>>(async () => ({})),
	},
}));

const post = {
	postType: PostType.Instagram,
	postOwner: "alice",
	post: "p1",
} as ScrapeResponse;

function getEmblaContainer(container: HTMLElement): HTMLElement {
	const node = container.querySelector<HTMLElement>('[data-slot="carousel-content"]')
		?.firstElementChild as HTMLElement | null;
	if (!node) {
		throw new Error("Embla container not rendered");
	}
	return node;
}

function getSlides(container: HTMLElement): HTMLElement[] {
	const nodes = Array.from(container.querySelectorAll<HTMLElement>('[data-slot="carousel-item"]'));
	if (nodes.length < 2) {
		throw new Error("Carousel slides not rendered");
	}
	return nodes;
}

function buildTree(files: string[]) {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
	const transport = createRouterTransport(() => {});
	return (
		<TransportProvider transport={transport}>
			<QueryClientProvider client={queryClient}>
				<FilesCarousel username="alice" post={{ ...post, files }} />
			</QueryClientProvider>
		</TransportProvider>
	);
}

function renderCarousel(files: string[]) {
	const utils = render(buildTree(files));
	const containerNode = getEmblaContainer(utils.container);
	const slides = getSlides(utils.container);
	const imgs = Array.from(utils.container.querySelectorAll("img")) as HTMLImageElement[];
	const videos = Array.from(utils.container.querySelectorAll("video")) as HTMLVideoElement[];
	if (imgs.length + videos.length < files.length) {
		throw new Error("Slide media not rendered");
	}
	// jsdom performs no layout, so drive each slide's offsetHeight from the test.
	const heights = slides.map(() => 0);
	slides.forEach((slide, i) => {
		Object.defineProperty(slide, "offsetHeight", { configurable: true, get: () => heights[i] });
	});
	return { ...utils, containerNode, imgs, videos, heights };
}

// Runs the requestAnimationFrame callbacks (e.g. the deferred height sync)
// while the carousel is still mounted.
async function flushFrame() {
	await act(async () => {
		await new Promise((resolve) => requestAnimationFrame(resolve));
	});
}

// Mirrors FileSheet.refreshEditedFile: saving a crop or a rotation bumps the
// file's cache buster through this event so its media reloads.
function dispatchCropRefresh(username: string, file: string, cacheBuster: number) {
	act(() => {
		window.dispatchEvent(
			new CustomEvent("fileCropped", {
				detail: { username, postType: "instagram", postOwner: "alice", file, cacheBuster },
			}),
		);
	});
}

describe("FilesCarousel", () => {
	it("sizes the container to the selected slide's media as it loads, including shrinking after a crop", async () => {
		const { containerNode, imgs, heights } = renderCarousel(["a.jpg", "b.jpg"]);

		// First load of slide 0's image: the container adopts its height.
		heights[0] = 300;
		fireEvent.load(imgs[0]);
		expect(containerNode.style.height).toBe("300px");

		// A crop replaces the image with a shorter version and reloads it:
		// the container must shrink instead of staying at the old maximum.
		heights[0] = 150;
		fireEvent.load(imgs[0]);
		expect(containerNode.style.height).toBe("150px");

		// A rotate can make it taller again.
		heights[0] = 420;
		fireEvent.load(imgs[0]);
		expect(containerNode.style.height).toBe("420px");

		await flushFrame();
	});

	it("does not resize when a non-selected slide's media loads", async () => {
		const { containerNode, imgs, heights } = renderCarousel(["a.jpg", "b.jpg"]);

		heights[0] = 300;
		fireEvent.load(imgs[0]);
		expect(containerNode.style.height).toBe("300px");

		// Slide 1's image finishing its lazy load must not disturb slide 0.
		heights[1] = 250;
		fireEvent.load(imgs[1]);
		expect(containerNode.style.height).toBe("300px");

		await flushFrame();
	});

	it("follows the selected slide when navigating, keeping its loaded height until its media reloads", async () => {
		const { containerNode, imgs, heights } = renderCarousel(["a.jpg", "b.jpg"]);

		heights[0] = 300;
		fireEvent.load(imgs[0]);
		expect(containerNode.style.height).toBe("300px");

		heights[1] = 200;
		fireEvent.load(imgs[1]);

		fireEvent.click(screen.getByRole("button", { name: "Go to slide 2" }));
		await waitFor(() => {
			expect(containerNode.style.height).toBe("200px");
		});

		// Slide 1's layout shrinks (e.g. a viewport resize) but its media did
		// not reload: the container keeps the height observed at load time.
		heights[1] = 90;
		fireEvent.click(screen.getByRole("button", { name: "Go to slide 1" }));
		await waitFor(() => {
			expect(containerNode.style.height).toBe("300px");
		});
		fireEvent.click(screen.getByRole("button", { name: "Go to slide 2" }));
		await waitFor(() => {
			expect(containerNode.style.height).toBe("200px");
		});

		// Once slide 1's media reloads, the container follows the new height.
		fireEvent.click(screen.getByRole("button", { name: "Go to slide 1" }));
		await waitFor(() => {
			expect(containerNode.style.height).toBe("300px");
		});
		fireEvent.click(screen.getByRole("button", { name: "Go to slide 2" }));
		await waitFor(() => {
			expect(containerNode.style.height).toBe("200px");
		});
		heights[1] = 120;
		fireEvent.load(imgs[1]);
		expect(containerNode.style.height).toBe("120px");

		await flushFrame();
	});

	it("refreshes single-file posts after a crop without pinning their height", () => {
		const utils = render(buildTree(["a.jpg"]));
		const img = utils.container.querySelector("img");
		if (!img) {
			throw new Error("Single-file image not rendered");
		}

		// Single-file posts render no carousel and no managed height at all.
		expect(utils.container.querySelector('[data-slot="carousel-content"]')).toBeNull();
		expect(img.getAttribute("src")).toBe("/api/storage/alice/instagram/alice/a.jpg");
		expect(img.className).toContain("h-auto");
		expect(img.style.height).toBe("");

		// Saving a crop bumps the cache buster so the image reloads...
		dispatchCropRefresh("alice", "a.jpg", 1720000000000);
		expect(img.getAttribute("src")).toBe("/api/storage/alice/instagram/alice/a.jpg?v=1720000000000");

		// ...and nothing pins its height once the cropped image arrives.
		fireEvent.load(img);
		expect(img.style.height).toBe("");
		expect(img.className).toContain("h-auto");
	});

	it("resizes carousel videos after a rotate reloads them", async () => {
		const { containerNode, videos, heights } = renderCarousel(["a.mp4", "b.mp4"]);

		// Rotating bumps the file's cache buster, reloading only that video.
		dispatchCropRefresh("alice", "a.mp4", 1720000000000);
		expect(videos[0].getAttribute("src")).toBe("/api/storage/alice/instagram/alice/a.mp4?v=1720000000000");
		expect(videos[1].getAttribute("src")).toBe("/api/storage/alice/instagram/alice/b.mp4");

		// Landscape metadata: the container adopts the video's height.
		heights[0] = 300;
		fireEvent.loadedMetadata(videos[0]);
		expect(containerNode.style.height).toBe("300px");

		// Rotating to portrait makes the video taller when it reloads.
		heights[0] = 420;
		fireEvent.loadedMetadata(videos[0]);
		expect(containerNode.style.height).toBe("420px");

		// Rotating back shrinks it again.
		heights[0] = 300;
		fireEvent.loadedMetadata(videos[0]);
		expect(containerNode.style.height).toBe("300px");

		await flushFrame();
	});
});
