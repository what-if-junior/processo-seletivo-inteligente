import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// jsdom não implementa window.matchMedia; embla-carousel e use-mobile dependem
// dele. Stub mínimo para evitar "undefined is not a function" nos testes.
if (typeof window !== "undefined" && !window.matchMedia) {
  window.matchMedia = (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }) as unknown as MediaQueryList;
}

// jsdom não implementa IntersectionObserver (usado pelo carrossel).
if (typeof globalThis !== "undefined" && !("IntersectionObserver" in globalThis)) {
  class IntersectionObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
    root = null;
    rootMargin = "";
    thresholds = [];
  }
  (globalThis as Record<string, unknown>).IntersectionObserver =
    IntersectionObserverStub;
}

afterEach(() => {
  cleanup();
});
