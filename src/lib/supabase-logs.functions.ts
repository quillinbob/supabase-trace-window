import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { Service, Trace } from "./traces";

const input = z.object({
  projectRef: z.string().regex(/^[a-z0-9]{20}$/, "Project ref is 20 lowercase letters/digits"),
  token: z.string().min(10),
  sinceIso: z.string().optional(),
});

const SQL_WITH_TIME = `select id, timestamp, request.method as method, request.path as path, response.status_code as status, response.origin_time as origin_time, r.cf_ray as ray
from edge_logs cross join unnest(metadata) as m cross join unnest(m.request) as request cross join unnest(m.response) as response
cross join unnest(request.headers) as r order by timestamp desc limit 200`;
const SQL_BASIC = `select id, timestamp, request.method as method, request.path as path, response.status_code as status
from edge_logs cross join unnest(metadata) as m cross join unnest(m.request) as request cross join unnest(m.response) as response
order by timestamp desc limit 200`;

function serviceOf(path: string): Service {
  if (path.startsWith("/auth")) return "auth";
  if (path.startsWith("/storage")) return "storage";
  if (path.startsWith("/realtime")) return "realtime";
  if (path.startsWith("/functions")) return "functions";
  return "rest";
}

type Row = Record<string, unknown>;

async function run(ref: string, token: string, sql: string, start: string, end: string) {
  const url = new URL(`https://api.supabase.com/v1/projects/${ref}/analytics/endpoints/logs.all`);
  url.searchParams.set("sql", sql);
  url.searchParams.set("iso_timestamp_start", start);
  url.searchParams.set("iso_timestamp_end", end);
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  const body = (await res.json().catch(() => ({}))) as { result?: Row[]; error?: unknown };
  return { status: res.status, rows: body.result, error: body.error };
}

export const fetchSupabaseTraces = createServerFn({ method: "POST" })
  .inputValidator((d) => input.parse(d))
  .handler(async ({ data }): Promise<{ traces: Trace[]; error?: string }> => {
    const end = new Date();
    const start = data.sinceIso ? new Date(data.sinceIso) : new Date(end.getTime() - 15 * 60 * 1000);
    let r = await run(data.projectRef, data.token, SQL_WITH_TIME, start.toISOString(), end.toISOString());
    if (r.status === 401 || r.status === 403) return { traces: [], error: "The access token was rejected for this project." };
    if (r.status === 404) return { traces: [], error: "No project found with that ref." };
    if (!r.rows || r.error) r = await run(data.projectRef, data.token, SQL_BASIC, start.toISOString(), end.toISOString());
    if (!r.rows) {
      console.error("logs query failed", r.status, r.error);
      return { traces: [], error: "Couldn't read logs right now. Try again shortly." };
    }
    const traces: Trace[] = r.rows.map((row) => {
      const path = String(row["path"] ?? "/");
      const ts = Number(row["timestamp"] ?? 0);
      const time = ts > 1e14 ? Math.floor(ts / 1000) : ts;
      const duration = Number(row["origin_time"] ?? 0);
      return {
        id: String(row["id"]), time, service: serviceOf(path), method: String(row["method"] ?? "GET"),
        path, status: Number(row["status"] ?? 0), duration, region: String(row["ray"] ?? "—").split("-").pop() ?? "—",
        spans: duration > 0 ? [{ name: "origin", start: 0, duration, depth: 0 }] : [],
      };
    });
    return { traces };
  });
