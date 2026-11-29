import { describe, expect, it } from "vitest";
import { browserReachableApiUrl } from "./api-url";

describe("browserReachableApiUrl", () => {
  it("accepts a public host with port", () => {
    expect(browserReachableApiUrl("http://64.181.185.59:5005")).toBe(
      "http://64.181.185.59:5005",
    );
  });

  it("accepts localhost", () => {
    expect(browserReachableApiUrl("http://localhost:5005")).toBe(
      "http://localhost:5005",
    );
  });

  it("accepts a real domain", () => {
    expect(browserReachableApiUrl("https://api.exemplo.com")).toBe(
      "https://api.exemplo.com",
    );
  });

  it("strips trailing slashes", () => {
    expect(browserReachableApiUrl("http://localhost:5005///")).toBe(
      "http://localhost:5005",
    );
  });

  it("rejects Docker service hostnames", () => {
    expect(browserReachableApiUrl("http://backend:5005")).toBeNull();
    expect(browserReachableApiUrl("http://postgres:5432")).toBeNull();
    expect(browserReachableApiUrl("http://admin-web:3000")).toBeNull();
    expect(browserReachableApiUrl("http://candidate-app:3001")).toBeNull();
  });

  it("rejects empty, whitespace and undefined", () => {
    expect(browserReachableApiUrl("")).toBeNull();
    expect(browserReachableApiUrl("   ")).toBeNull();
    expect(browserReachableApiUrl(undefined)).toBeNull();
  });

  it("rejects non-http protocols and garbage", () => {
    expect(browserReachableApiUrl("ftp://exemplo.com")).toBeNull();
    expect(browserReachableApiUrl("not a url")).toBeNull();
    expect(browserReachableApiUrl("/relative/path")).toBeNull();
  });
});
