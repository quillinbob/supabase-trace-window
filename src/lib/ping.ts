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
  // One trace, three spans: a root "ping" span with a GET and a POST child.
  // Each child request carries its own W3C traceparent, so Supabase's API
  // gateway logs both requests under the same trace ID.
  const trace_id = makeTraceId();
  const root_id = makeSpanId();
  const span_id = makeSpanId(); // GET span — stored on the trace row
  const insert_id = makeSpanId(); // POST span
  const t0 = performance.now();
  const round = (n: number) => Math.round(n * 100) / 100;

  const res = await db.from("traces").select("id").limit(1)
    .setHeader("traceparent", makeTraceparent(trace_id, span_id));
  const getEnd = performance.now();
  const duration_ms = round(getEnd - t0);
  const status = statusFromError(res.error, res.status);

  const ins = await db.from("traces").insert({
    name, source, service: "rest", method: "GET", path: "/rest/v1/traces", status, duration_ms, trace_id, span_id,
  }).setHeader("traceparent", makeTraceparent(trace_id, insert_id));
  const end = performance.now();
  if (ins.error) throw new Error(ins.error.message);

  const spans: SpanRow[] = [
    { trace_id, span_id: root_id, parent_span_id: null, name: "ping", start_ms: 0, duration_ms: round(end - t0), status },
    { trace_id, span_id, parent_span_id: root_id, name: "GET /rest/v1/traces", start_ms: 0, duration_ms, status },
    { trace_id, span_id: insert_id, parent_span_id: root_id, name: "POST /rest/v1/traces", start_ms: round(getEnd - t0), duration_ms: round(end - getEnd), status: ins.status || 201 },
  ];
  // Span breakdown is best-effort: a failure here must not fail the ping.
  await db.from("spans").insert(spans);
}

export type SpanRow = {
  trace_id: string;
  span_id: string;
  parent_span_id: string | null;
  name: string;
  start_ms: number;
  duration_ms: number;
  status: number;
};

export async function fetchSpans(traceId: string): Promise<SpanRow[]> {
  const { data } = await db.from("spans").select("trace_id,span_id,parent_span_id,name,start_ms,duration_ms,status")
    .eq("trace_id", traceId).order("start_ms", { ascending: true });
  return ((data ?? []) as SpanRow[]).map((s) => ({ ...s, start_ms: Number(s.start_ms), duration_ms: Number(s.duration_ms) }))
    .sort((a, b) => (a.parent_span_id === null ? -1 : b.parent_span_id === null ? 1 : a.start_ms - b.start_ms));
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)] ?? 0;
}
