export type Service = "auth" | "rest" | "storage" | "realtime" | "functions";
export const SERVICES: Service[] = ["auth", "rest", "storage", "realtime", "functions"];

export interface Span { name: string; start: number; duration: number; depth: number }
export interface Trace {
  id: string; time: number; service: Service; method: string; path: string;
  status: number; duration: number; region: string; spans: Span[];
}

const ROUTES: Record<Service, [string, string][]> = {
  auth: [["POST", "/auth/v1/token?grant_type=password"], ["GET", "/auth/v1/user"], ["POST", "/auth/v1/logout"], ["POST", "/auth/v1/signup"]],
  rest: [["GET", "/rest/v1/orders?select=*"], ["GET", "/rest/v1/profiles?id=eq.42"], ["POST", "/rest/v1/events"], ["PATCH", "/rest/v1/tasks?id=eq.7"], ["GET", "/rest/v1/rpc/search_items"]],
  storage: [["GET", "/storage/v1/object/public/avatars/u_19.png"], ["POST", "/storage/v1/object/uploads/report.pdf"], ["DELETE", "/storage/v1/object/uploads/tmp.bin"]],
  realtime: [["GET", "/realtime/v1/websocket"], ["POST", "/realtime/v1/api/broadcast"]],
  functions: [["POST", "/functions/v1/send-email"], ["POST", "/functions/v1/stripe-webhook"], ["GET", "/functions/v1/og-image"]],
};
const REGIONS = ["us-east-1", "eu-west-2", "ap-southeast-1"];

const pick = <T,>(a: T[]): T => a[Math.floor(Math.random() * a.length)] as T;

function spansFor(service: Service, total: number): Span[] {
  const s: Span[] = [{ name: "edge.gateway", start: 0, duration: total, depth: 0 }];
  const g = Math.max(1, total * 0.08);
  const inner = total - g * 2;
  const steps: Record<Service, string[]> = {
    auth: ["gotrue.verify", "postgres.query auth.users", "jwt.sign"],
    rest: ["postgrest.parse", "postgres.rls_check", "postgres.query", "json.serialize"],
    storage: ["storage.authorize", "postgres.query storage.objects", "s3.transfer"],
    realtime: ["realtime.authorize", "channel.join"],
    functions: ["deno.boot", "function.handler", "fetch upstream"],
  };
  const names = steps[service];
  let t = g;
  names.forEach((n, i) => {
    const d = i === names.length - 1 ? inner - (t - g) : inner * (0.1 + Math.random() * 0.4);
    const dur = Math.max(0.5, Math.min(d, g + inner - t));
    s.push({ name: n, start: t, duration: dur, depth: 1 });
    t += dur;
  });
  return s;
}

let seq = 0;
export function makeTrace(now: number): Trace {
  const service = pick(SERVICES);
  const [method, path] = pick(ROUTES[service]);
  const base = { auth: 60, rest: 25, storage: 90, realtime: 15, functions: 180 }[service];
  const slow = Math.random() < 0.06;
  const duration = Math.round((base * (0.4 + Math.random() * 1.4) * (slow ? 6 : 1)) * 10) / 10;
  const r = Math.random();
  const status = r < 0.04 ? pick([500, 502, 504]) : r < 0.1 ? pick([400, 401, 403, 404]) : method === "POST" ? 201 : 200;
  seq += 1;
  return {
    id: `${now.toString(36)}-${seq.toString(36)}`, time: now, service, method, path, status, duration,
    region: pick(REGIONS), spans: spansFor(service, duration),
  };
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)] ?? 0;
}
