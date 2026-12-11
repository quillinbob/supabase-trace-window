import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { db } from "@/lib/db";
import { fetchSpans, notifyRealtime, percentile, sendPing, type SpanRow, type TraceRow } from "@/lib/ping";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "PingScope — live trace viewer for Supabase" },
      { name: "description", content: "Every request to Supabase, traced live. Tap PING to add yours." },
      { property: "og:title", content: "PingScope — live trace viewer for Supabase" },
      { property: "og:description", content: "Every request to Supabase, traced live. Tap PING to add yours." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Index,
});

const SERVICES = ["auth", "rest", "storage", "realtime", "functions"] as const;
const SERVICE_COLOR: Record<string, string> = {
  auth: "var(--chart-3)", rest: "var(--chart-1)", storage: "var(--chart-2)", realtime: "var(--chart-4)", functions: "var(--chart-5)",
};
const MAX = 200;
type StatusFilter = "all" | "ok" | "4xx" | "5xx";

const st = (t: TraceRow) => t.status ?? 0;
const dur = (t: TraceRow) => Number(t.duration_ms ?? 0);
const ms = (t: TraceRow) => new Date(t.created_at).getTime();

// Spans are written just after the trace row, so retry briefly if none yet.
function useSpans(traceId: string | null | undefined): SpanRow[] {
  const [spans, setSpans] = useState<SpanRow[]>([]);
  useEffect(() => {
    setSpans([]);
    if (!traceId) return;
    let cancelled = false;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      void fetchSpans(traceId).then((s) => {
        if (cancelled) return;
        if (s.length) setSpans(s);
        else if (++tries < 8) timer = setTimeout(load, 700);
      });
    };
    load();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [traceId]);
  return spans;
}

function spanColor(s: SpanRow) {
  if (!s.parent_span_id) return "var(--chart-4)";
  if (s.name.startsWith("Realtime")) return "var(--chart-3)";
  return s.name.startsWith("GET") ? "var(--chart-1)" : "var(--chart-2)";
}

function Waterfall({ spans, large = false }: { spans: SpanRow[]; large?: boolean }) {
  if (!spans.length) {
    return <p className="font-mono text-sm text-muted-foreground">No span breakdown for this trace.</p>;
  }
  const total = Math.max(1, ...spans.map((s) => s.start_ms + s.duration_ms));
  return (
    <div className="space-y-3 font-mono text-sm">
      {spans.map((s) => (
        <div key={s.span_id}>
          <div className="flex justify-between gap-2">
            <span className={`truncate ${s.parent_span_id ? "pl-4 text-muted-foreground" : "font-semibold"}`}>{s.parent_span_id ? "└ " : ""}{s.name}</span>
            <span className="shrink-0">{s.duration_ms.toFixed(1)} ms</span>
          </div>
          <div className="relative mt-1 h-4 rounded-sm bg-muted">
            <div className="absolute h-full rounded-sm" style={{ left: `${(s.start_ms / total) * 100}%`, width: `${Math.max(1, (s.duration_ms / total) * 100)}%`, background: spanColor(s) }} />
          </div>
          {!large && <div className="text-[10px] text-muted-foreground">span {s.span_id}</div>}
        </div>
      ))}
    </div>
  );
}

function statusClass(s: number) {
  return s >= 500 ? "text-destructive" : s >= 400 ? "text-warning" : "text-primary";
}

function Index() {
  const [traces, setTraces] = useState<TraceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [auto, setAuto] = useState(false);
  const [name, setName] = useState("");
  const [pinging, setPinging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [services, setServices] = useState<Set<string>>(new Set(SERVICES));
  const [status, setStatus] = useState<StatusFilter>("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [now, setNow] = useState(0);
  const [big, setBig] = useState(false);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).has("screen")) setBig(true);
  }, []);

  useEffect(() => {
    setNow(Date.now());
    const i = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(i);
  }, []);

  useEffect(() => {
    let active = true;
    void db.from("traces").select("*").order("created_at", { ascending: false }).limit(MAX).then(({ data, error: e }) => {
      if (!active) return;
      if (e) setError("Couldn't load traces.");
      else setTraces((prev) => {
        const seen = new Set(prev.map((t) => t.id));
        return [...prev, ...(data ?? []).filter((t) => !seen.has(t.id))].slice(0, MAX);
      });
      setLoading(false);
    });
    const channel = db
      .channel(`traces-${Math.random().toString(36).slice(2)}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "traces" }, (payload: { new: TraceRow }) => {
        const row = payload.new as TraceRow;
        notifyRealtime(row.trace_id);
        setTraces((prev) => (prev.some((t) => t.id === row.id) ? prev : [row, ...prev].slice(0, MAX)));
      })
      .subscribe();
    return () => { active = false; void db.removeChannel(channel); };
  }, []);

  useEffect(() => {
    if (!auto) return;
    let cancelled = false;
    const i = setInterval(() => {
      if (!cancelled) sendPing("auto", "auto").catch(() => setError("An automatic ping failed."));
    }, 2000);
    return () => { cancelled = true; clearInterval(i); };
  }, [auto]);

  const ping = async () => {
    setPinging(true); setError(null);
    try { await sendPing("manual", name.trim() || "anonymous"); }
    catch { setError("Your ping couldn't be saved. Try again."); }
    finally { setPinging(false); }
  };

  const filtered = useMemo(() => traces.filter((t) => {
    if (!services.has(t.service ?? "rest")) return false;
    const s = st(t);
    if (status === "ok" && s >= 400) return false;
    if (status === "4xx" && (s < 400 || s >= 500)) return false;
    if (status === "5xx" && s < 500) return false;
    const q = query.trim().toLowerCase();
    return !q || `${t.name ?? ""} ${t.method ?? ""} ${t.path ?? ""} ${s} ${t.trace_id ?? ""}`.toLowerCase().includes(q);
  }), [traces, services, status, query]);

  const stats = useMemo(() => {
    const d = filtered.map(dur);
    const errors = filtered.filter((t) => st(t) >= 500).length;
    const recent = filtered.filter((t) => now - ms(t) < 10000).length / 10;
    return { count: filtered.length, p50: percentile(d, 50), p95: percentile(d, 95), err: filtered.length ? (errors / filtered.length) * 100 : 0, rps: recent };
  }, [filtered, now]);

  const buckets = useMemo(() => {
    const b = Array.from({ length: 60 }, () => ({ ok: 0, err: 0 }));
    for (const t of filtered) {
      const slot = b[59 - Math.floor((now - ms(t)) / 1000)];
      if (slot) { if (st(t) >= 400) slot.err++; else slot.ok++; }
    }
    return b;
  }, [filtered, now]);
  const peak = Math.max(1, ...buckets.map((x) => x.ok + x.err));
  const chartPx = big ? 112 : 48;

  const humans = useMemo(() => traces.filter((t) => t.source === "manual"), [traces]);
  const latestHuman = humans[0] ?? null;
  const fastestHuman = useMemo(
    () => humans.reduce<TraceRow | null>((best, t) => (!best || dur(t) < dur(best) ? t : best), null),
    [humans],
  );

  const selected = traces.find((t) => t.id === selectedId) ?? null;
  const selectedSpans = useSpans(selected?.trace_id);
  const latestSpans = useSpans(big ? latestHuman?.trace_id : null);
  const toggleService = (s: string) => setServices((prev) => {
    const n = new Set(prev); if (n.has(s)) n.delete(s); else n.add(s); return n;
  });

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-border px-6 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="grid size-8 shrink-0 place-items-center rounded-md bg-primary text-primary-foreground" style={{ boxShadow: "var(--glow)" }}>
            <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><path d="M2 12h4l3-8 6 16 3-8h4" /></svg>
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-lg font-semibold tracking-tight">PingScope</h1>
            <p className="truncate text-xs text-muted-foreground">Every request to Supabase, traced live. Tap PING to add yours.</p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" aria-label="Your name" maxLength={40}
            className="w-40 rounded-md border border-input bg-card px-3 py-2 font-mono text-xs outline-hidden focus:border-ring" />
          <button onClick={() => void ping()} disabled={pinging}
            className="rounded-md bg-primary px-6 py-2 font-mono text-sm font-bold tracking-widest text-primary-foreground hover:bg-primary/90 disabled:opacity-60"
            style={{ boxShadow: "var(--glow)" }}>
            {pinging ? "…" : "PING"}
          </button>
          <button onClick={() => setAuto((a) => !a)} role="switch" aria-checked={auto}
            className="flex items-center gap-2 rounded-md border border-border bg-secondary px-3 py-2 font-mono text-xs hover:bg-accent">
            <span className={`size-2 rounded-full ${auto ? "live-dot bg-primary" : "bg-muted-foreground"}`} />
            Auto traffic {auto ? "ON" : "OFF"}
          </button>
          <button onClick={() => setBig((b) => !b)} aria-pressed={big}
            className="rounded-md border border-border bg-secondary px-3 py-2 font-mono text-xs text-foreground hover:bg-accent">
            {big ? "Exit big screen" : "Big screen"}
          </button>
        </div>
      </header>
      {error && <div className="border-b border-border bg-destructive/15 px-6 py-2 text-xs text-destructive">{error}</div>}

      {big && (
        <section className="grid gap-px border-b border-border bg-border md:grid-cols-[1fr_1fr_auto]">
          <div className="bg-background px-8 py-6">
            <div className="text-sm uppercase tracking-wider text-muted-foreground">Latest human ping</div>
            {latestHuman ? (
              <div key={latestHuman.id} className="row-flash mt-2">
                <div className="truncate text-5xl font-semibold text-primary">{latestHuman.name}</div>
                <div className="mt-1 font-mono text-3xl">{dur(latestHuman).toFixed(0)} ms</div>
                <div className="mt-2 truncate font-mono text-sm text-muted-foreground">trace {latestHuman.trace_id}</div>
                <div className="mt-3"><Waterfall spans={latestSpans} large /></div>
              </div>
            ) : (
              <div className="mt-2 text-3xl text-muted-foreground">Waiting for the first PING…</div>
            )}
          </div>
          <div className="bg-background px-8 py-6">
            <div className="text-sm uppercase tracking-wider text-muted-foreground">Fastest human 🏆</div>
            {fastestHuman ? (
              <div className="mt-2">
                <div className="truncate text-5xl font-semibold">{fastestHuman.name}</div>
                <div className="mt-1 font-mono text-3xl text-primary">{dur(fastestHuman).toFixed(0)} ms</div>
              </div>
            ) : (
              <div className="mt-2 text-3xl text-muted-foreground">—</div>
            )}
          </div>
          <div className="flex items-center gap-5 bg-background px-8 py-6">
            <img src="/qr.svg" alt="QR code for supabase-trace-window.lovable.app" className="size-36 rounded-md bg-white p-1" />
            <div>
              <div className="text-2xl font-semibold">Scan &amp; tap PING</div>
              <div className="mt-1 font-mono text-sm text-muted-foreground">supabase-trace-window<br />.lovable.app</div>
            </div>
          </div>
        </section>
      )}

      <section className="grid grid-cols-2 gap-px border-b border-border bg-border sm:grid-cols-5">
        {[
          ["Traces", String(stats.count)],
          ["Req / sec", stats.rps.toFixed(1)],
          ["p50", `${stats.p50.toFixed(0)} ms`],
          ["p95", `${stats.p95.toFixed(0)} ms`],
          ["5xx rate", `${stats.err.toFixed(1)}%`],
        ].map(([k, v]) => (
          <div key={k} className={`bg-background ${big ? "px-8 py-5" : "px-6 py-3"}`}>
            <div className={`uppercase tracking-wider text-muted-foreground ${big ? "text-sm" : "text-[11px]"}`}>{k}</div>
            <div className={`font-mono ${big ? "text-4xl" : "text-xl"}`}>{v}</div>
          </div>
        ))}
      </section>

      <section className="border-b border-border px-6 py-3">
        <div className="flex items-end gap-0.5" style={{ height: chartPx }} aria-label="Requests over the last 60 seconds">
          {buckets.map((b, i) => (
            <div key={i} className="flex flex-1 flex-col justify-end">
              <div className="bg-destructive" style={{ height: `${(b.err / peak) * chartPx}px` }} />
              <div className="bg-primary/70" style={{ height: `${(b.ok / peak) * chartPx}px` }} />
            </div>
          ))}
        </div>
        <div className="mt-1 flex justify-between font-mono text-[10px] text-muted-foreground"><span>-60s</span><span>now</span></div>
      </section>

      <section className={`${big ? "hidden" : "flex"} flex-wrap items-center gap-2 border-b border-border px-6 py-3`}>
        {SERVICES.map((s) => (
          <button key={s} onClick={() => toggleService(s)} aria-pressed={services.has(s)}
            className={`flex items-center gap-1.5 rounded-full border px-3 py-1 font-mono text-xs ${services.has(s) ? "border-border bg-secondary" : "border-transparent text-muted-foreground opacity-50"}`}>
            <span className="size-2 rounded-full" style={{ background: SERVICE_COLOR[s] }} />{s}
          </button>
        ))}
        <div className="mx-2 h-5 w-px bg-border" />
        {(["all", "ok", "4xx", "5xx"] as StatusFilter[]).map((f) => (
          <button key={f} onClick={() => setStatus(f)} aria-pressed={status === f}
            className={`rounded-md px-2.5 py-1 font-mono text-xs ${status === f ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-accent"}`}>{f}</button>
        ))}
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter name, path, status, trace…" aria-label="Search traces"
          className="ml-auto w-64 rounded-md border border-input bg-card px-3 py-1.5 font-mono text-xs outline-hidden focus:border-ring" />
      </section>

      <main className={`grid min-h-0 flex-1 ${big ? "" : "lg:grid-cols-[minmax(0,1fr)_420px]"}`}>
        <div className={`${big ? "" : "max-h-[calc(100vh-280px)]"} min-h-96 overflow-auto`}>
          <table className={`w-full font-mono ${big ? "text-base" : "text-xs"}`}>
            <thead className="sticky top-0 bg-background text-left text-muted-foreground">
              <tr className="border-b border-border">
                <th className="px-6 py-2 font-normal">time</th><th className="font-normal">trace</th><th className="font-normal">service</th>
                <th className="font-normal">request</th><th className="font-normal">status</th><th className="pr-6 text-right font-normal">GET ms</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((t) => {
                const manual = t.source === "manual";
                const time = ms(t);
                return (
                  <tr key={t.id} onClick={() => setSelectedId(t.id)}
                    className={`row-flash cursor-pointer border-b border-border/50 hover:bg-accent ${selectedId === t.id ? "bg-accent" : manual ? "bg-primary/10" : ""}`}>
                    <td className={`whitespace-nowrap px-6 py-1.5 text-muted-foreground ${manual ? "border-l-2 border-primary" : ""}`}>
                      {new Date(time).toLocaleTimeString([], { hour12: false })}.{String(time % 1000).padStart(3, "0")}
                    </td>
                    <td className="text-muted-foreground">
                      <span className="flex items-center gap-1.5 whitespace-nowrap">
                        {(t.trace_id ?? "").slice(0, 8)}
                        {t.span_id && <span className="rounded-sm border border-border px-1 py-0.5 text-[9px] leading-none">W3C</span>}
                      </span>
                    </td>
                    <td><span className="flex items-center gap-1.5"><span className="size-2 rounded-full" style={{ background: SERVICE_COLOR[t.service ?? "rest"] }} />{t.service}</span></td>
                    <td className="max-w-0 truncate pr-4">
                      {manual && <span className="mr-2 rounded-sm bg-primary px-1.5 py-0.5 font-semibold text-primary-foreground">{t.name}</span>}
                      <span className="text-muted-foreground">{t.method}</span> {t.path}
                    </td>
                    <td className={statusClass(st(t))}>{st(t)}</td>
                    <td className={`pr-6 text-right ${dur(t) > 500 ? "text-warning" : ""}`}>{dur(t).toFixed(1)} ms</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!loading && filtered.length === 0 && (
            <p className="p-10 text-center text-sm text-muted-foreground">{traces.length ? "No traces match these filters." : "No traces yet. Tap PING to send the first one."}</p>
          )}
          {loading && <p className="p-10 text-center text-sm text-muted-foreground">Loading traces…</p>}
        </div>

        <aside className={`${big ? "hidden" : ""} border-t border-border bg-card p-6 lg:border-t-0 lg:border-l`}>
          {selected ? (
            <div>
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">Trace detail</h2>
                <button onClick={() => setSelectedId(null)} className="text-xs text-muted-foreground hover:text-foreground">Close</button>
              </div>
              <p className="mt-3 break-all font-mono text-sm"><span className="text-muted-foreground">{selected.method}</span> {selected.path}</p>
              <div className="mt-4 rounded-md border border-border bg-background p-4">
                <h3 className="mb-3 text-xs uppercase tracking-wider text-muted-foreground">Waterfall</h3>
                <Waterfall spans={selectedSpans} />
              </div>
              <dl className="mt-5 grid grid-cols-2 gap-3 font-mono text-xs">
                {([
                  ["status", <span className={statusClass(st(selected))}>{st(selected)}</span>],
                  ["GET duration", `${dur(selected).toFixed(2)} ms`],
                  ["name", selected.name ?? "—"],
                  ["source", selected.source ?? "—"],
                  ["service", selected.service ?? "—"],
                  ["time", new Date(selected.created_at).toLocaleString()],
                ] as const).map(([k, v]) => (
                  <div key={k}><dt className="text-muted-foreground">{k}</dt><dd className="truncate">{v}</dd></div>
                ))}
                <div className="col-span-2"><dt className="text-muted-foreground">trace id</dt><dd className="break-all">{selected.trace_id}</dd></div>
                {selected.span_id && (
                  <>
                    <div className="col-span-2"><dt className="text-muted-foreground">span id</dt><dd className="break-all">{selected.span_id}</dd></div>
                    <div className="col-span-2"><dt className="text-muted-foreground">traceparent</dt><dd className="break-all text-primary">00-{selected.trace_id}-{selected.span_id}-01</dd></div>
                    <p className="col-span-2 text-[11px] text-muted-foreground">Sent as a W3C traceparent header — the same trace ID appears in Supabase's API gateway logs.</p>
                  </>
                )}
              </dl>
            </div>
          ) : (
            <div className="grid h-full place-items-center text-center text-sm text-muted-foreground">
              <p>Click any trace to see its<br />timing breakdown.</p>
            </div>
          )}
        </aside>
      </main>
    </div>
  );
}
