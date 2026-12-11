import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/db", () => ({ db: {} }));
import { makeSpanId, makeTraceId, makeTraceparent, statusFromError } from "@/lib/ping";

describe("ping", () => {
  it("trace id is 32 hex chars", () => expect(makeTraceId()).toMatch(/^[0-9a-f]{32}$/));
  it("span id is 16 hex chars", () => expect(makeSpanId()).toMatch(/^[0-9a-f]{16}$/));
  it("builds a sampled W3C traceparent header", () => {
    expect(makeTraceparent("0123456789abcdef0123456789abcdef", "0123456789abcdef")).toBe(
      "00-0123456789abcdef0123456789abcdef-0123456789abcdef-01",
    );
  });
  it("status 200 on success", () => expect(statusFromError(null, 200)).toBe(200));
  it("uses error status when present", () => expect(statusFromError({ code: "x" }, 401)).toBe(401));
  it("falls back to 500", () => expect(statusFromError({ code: "x" }, 0)).toBe(500));
});
