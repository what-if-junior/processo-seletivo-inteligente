import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getChatSessionId, setChatSessionId } from "./api";

describe("chat session id storage", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  afterEach(() => {
    window.sessionStorage.clear();
  });

  it("starts empty", () => {
    expect(getChatSessionId()).toBeNull();
  });

  it("round-trips a session id", () => {
    setChatSessionId("srv-uuid-1");
    expect(getChatSessionId()).toBe("srv-uuid-1");
  });

  it("clears the stored id when passed null", () => {
    setChatSessionId("srv-uuid-1");
    setChatSessionId(null);
    expect(getChatSessionId()).toBeNull();
  });
});
