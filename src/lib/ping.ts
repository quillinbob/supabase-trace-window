import { db } from "@/lib/db";
import type { Tables } from "@/integrations/supabase/types";

export type TraceRow = Tables<"traces"> & { span_id: string | null };

function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function makeTraceId(): string {
  return randomHex(16);
}

export function makeSpanId(): string {
  return randomHex(8);
}

export function makeTraceparent(traceId: string, spanId: string): string {
  return `00-${traceId}-${spanId}-01`;
}

export function statusFromError(error: { code?: string; status?: number } | null, httpStatus?: number): number {
  if (!error) return 200;
  if (httpStatus && httpStatus >= 400) return httpStatus;
  return 500;
}

export async function sendPing(source: "auto" | "manual", name: string): Promise<void> {
  const trace_id = makeTraceId();
  const span_id = makeSpanId();
  const traceparent = makeTraceparent(trace_id, span_id);
  const start = performance.now();
  // Real W3C trace context: Supabase's API gateway records this trace ID in its logs.
  const res = await db.from("traces").select("id").limit(1).setHeader("traceparent", traceparent);
  const duration_ms = Math.round((performance.now() - start) * 100) / 100;
  const status = statusFromError(res.error, res.status);
  const { error } = await db.from("traces").insert({
    name, source, service: "rest", method: "GET", path: "/rest/v1/traces", status, duration_ms, trace_id, span_id,
  });
  if (error) throw new Error(error.message);
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)] ?? 0;
}
