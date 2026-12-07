import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

if (typeof window !== "undefined") {
	if (!window.matchMedia) {
		Object.defineProperty(window, "matchMedia", {
			writable: true,
			configurable: true,
			value: vi.fn<(query: string) => MediaQueryList>().mockImplementation((query: string) => ({
				matches: false,
				media: query,
				onchange: null,
				addListener: vi.fn<() => void>(),
				removeListener: vi.fn<() => void>(),
				addEventListener: vi.fn<() => void>(),
				removeEventListener: vi.fn<() => void>(),
				dispatchEvent: vi.fn<() => boolean>(() => false),
			})),
		});
	}

	if (!globalThis.ResizeObserver) {
		globalThis.ResizeObserver = class ResizeObserver {
			observe() {}
			unobserve() {}
			disconnect() {}
		};
	}

	if (!Element.prototype.scrollIntoView) {
		Element.prototype.scrollIntoView = vi.fn<() => void>();
	}
}

afterEach(() => {
	cleanup();
	document.cookie = "jwt=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
});
