import { describe, expect, it, vi } from "vitest";
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
import { makeTraceId, statusFromError } from "@/lib/ping";

describe("ping", () => {
  it("trace id is 32 hex chars", () => expect(makeTraceId()).toMatch(/^[0-9a-f]{32}$/));
  it("status 200 on success", () => expect(statusFromError(null, 200)).toBe(200));
  it("uses error status when present", () => expect(statusFromError({ code: "x" }, 401)).toBe(401));
  it("falls back to 500", () => expect(statusFromError({ code: "x" }, 0)).toBe(500));
});
