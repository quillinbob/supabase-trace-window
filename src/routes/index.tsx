import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { fetchSupabaseTraces } from "@/lib/supabase-logs.functions";
import { useEffect, useMemo, useState } from "react";
import { SERVICES, makeTrace, percentile, type Service, type Trace } from "@/lib/traces";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "PingScope — live trace viewer for Supabase" },
      { name: "description", content: "Stream, filter and inspect Supabase request traces in real time." },
      { property: "og:title", content: "PingScope — live trace viewer for Supabase" },
      { property: "og:description", content: "Stream, filter and inspect Supabase request traces in real time." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Index,
});

const SERVICE_COLOR: Record<Service, string> = {
  auth: "var(--chart-3)", rest: "var(--chart-1)", storage: "var(--chart-2)", realtime: "var(--chart-4)", functions: "var(--chart-5)",
};
const MAX = 400;
type StatusFilter = "all" | "ok" | "4xx" | "5xx";

function statusClass(s: number) {
  return s >= 500 ? "text-destructive" : s >= 400 ? "text-warning" : "text-primary";
}

function Index() {
  const [traces, setTraces] = useState<Trace[]>([]);
  const [paused, setPaused] = useState(false);
  const [services, setServices] = useState<Set<Service>>(new Set(SERVICES));
  const [status, setStatus] = useState<StatusFilter>("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [conn, setConn] = useState<{ projectRef: string; token: string } | null>(null);
  const [refInput, setRefInput] = useState("");
  const [tokenInput, setTokenInput] = useState("");
  const [connError, setConnError] = useState<string | null>(null);
  const [showConnect, setShowConnect] = useState(false);
  const fetchLogs = useServerFn(fetchSupabaseTraces);

  useEffect(() => {
    if (!conn || paused) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const res = await fetchLogs({ data: conn });
        if (cancelled) return;
        if (res.error) setConnError(res.error);
        else {
          setConnError(null);
          setTraces((prev) => {
            const seen = new Set(prev.map((t) => t.id));
            const fresh = res.traces.filter((t) => !seen.has(t.id));
            return [...fresh, ...prev].sort((a, b) => b.time - a.time).slice(0, MAX);
          });
        }
      } catch {
        if (!cancelled) setConnError("Couldn't reach Supabase. Retrying…");
      }
      if (!cancelled) timer = setTimeout(poll, 5000);
    };
    void poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [conn, paused, fetchLogs]);

  useEffect(() => {
    if (paused || conn) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      setTraces((prev) => [makeTrace(Date.now()), ...prev].slice(0, MAX));
      timer = setTimeout(tick, 120 + Math.random() * 500);
    };
    tick();
    return () => clearTimeout(timer);
  }, [paused, conn]);

  const filtered = useMemo(() => traces.filter((t) => {
    if (!services.has(t.service)) return false;
    if (status === "ok" && t.status >= 400) return false;
    if (status === "4xx" && (t.status < 400 || t.status >= 500)) return false;
    if (status === "5xx" && t.status < 500) return false;
    const q = query.trim().toLowerCase();
    return !q || `${t.method} ${t.path} ${t.status} ${t.region}`.toLowerCase().includes(q);
  }), [traces, services, status, query]);

  const stats = useMemo(() => {
    const d = filtered.map((t) => t.duration);
    const errors = filtered.filter((t) => t.status >= 500).length;
    const newest = filtered[0]?.time ?? 0;
    const lastMin = filtered.filter((t) => newest - t.time < 10000).length / 10;
    return { count: filtered.length, p50: percentile(d, 50), p95: percentile(d, 95), err: filtered.length ? (errors / filtered.length) * 100 : 0, rps: lastMin };
  }, [filtered]);

  const buckets = useMemo(() => {
    const newest = conn ? Date.now() : (traces[0]?.time ?? 0);
    const b = Array.from({ length: 60 }, () => ({ ok: 0, err: 0 }));
    for (const t of filtered) {
      const i = 59 - Math.floor((newest - t.time) / 1000);
      const slot = b[i];
      if (slot) { if (t.status >= 400) slot.err++; else slot.ok++; }
    }
    return b;
  }, [filtered, traces]);
  const peak = Math.max(1, ...buckets.map((x) => x.ok + x.err));

  const selected = traces.find((t) => t.id === selectedId) ?? null;

  const toggleService = (s: Service) => setServices((prev) => {
    const n = new Set(prev); if (n.has(s)) n.delete(s); else n.add(s); return n;
  });

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <header className="flex items-center justify-between gap-4 border-b border-border px-6 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="grid size-8 shrink-0 place-items-center rounded-md bg-primary text-primary-foreground" style={{ boxShadow: "var(--glow)" }}>
            <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><path d="M2 12h4l3-8 6 16 3-8h4" /></svg>
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-lg font-semibold tracking-tight">PingScope</h1>
            <p className="truncate text-xs text-muted-foreground">Live trace viewer for Supabase · {conn ? `project ${conn.projectRef}` : "demo stream"}</p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
        <button onClick={() => {
            if (conn) { setConn(null); setTraces([]); setConnError(null); } else setShowConnect((v) => !v);
          }}
          className="rounded-md border border-border px-3 py-1.5 font-mono text-xs hover:bg-accent">
          {conn ? "Disconnect" : "Connect project"}
        </button>
        <button
          onClick={() => setPaused((p) => !p)}
          className="flex shrink-0 items-center gap-2 rounded-md border border-border bg-secondary px-3 py-1.5 font-mono text-xs hover:bg-accent"
        >
          <span className={`size-2 rounded-full ${paused ? "bg-muted-foreground" : "live-dot bg-primary"}`} />
          {paused ? "Resume" : "Pause"}
        </button>
        </div>
      </header>
      {showConnect && !conn && (
        <form onSubmit={(e) => {
            e.preventDefault();
            const projectRef = refInput.trim(); const token = tokenInput.trim();
            if (!/^[a-z0-9]{20}$/.test(projectRef)) { setConnError("Project ref should be the 20-character ID from your project URL."); return; }
            if (token.length < 10) { setConnError("Paste a personal access token."); return; }
            setTraces([]); setSelectedId(null); setConnError(null); setConn({ projectRef, token }); setShowConnect(false);
          }}
          className="flex flex-wrap items-end gap-3 border-b border-border bg-card px-6 py-4">
          <label className="text-xs text-muted-foreground">Project ref
            <input value={refInput} onChange={(e) => setRefInput(e.target.value)} placeholder="abcdefghijklmnopqrst"
              className="mt-1 block w-56 rounded-md border border-input bg-background px-3 py-1.5 font-mono text-xs text-foreground outline-hidden focus:border-ring" />
          </label>
          <label className="text-xs text-muted-foreground">Personal access token
            <input type="password" value={tokenInput} onChange={(e) => setTokenInput(e.target.value)} placeholder="sbp_…"
              className="mt-1 block w-72 rounded-md border border-input bg-background px-3 py-1.5 font-mono text-xs text-foreground outline-hidden focus:border-ring" />
          </label>
          <button type="submit" className="rounded-md bg-primary px-4 py-1.5 text-xs font-semibold text-primary-foreground">Start streaming</button>
          <p className="basis-full text-[11px] text-muted-foreground">Create a token under Account → Access Tokens in Supabase. It stays in this tab only and is never saved.</p>
        </form>
      )}
      {connError && <div className="border-b border-border bg-destructive/15 px-6 py-2 text-xs text-destructive">{connError}</div>}

      <section className="grid grid-cols-2 gap-px border-b border-border bg-border sm:grid-cols-5">
        {[
          ["Traces", String(stats.count)],
          ["Req / sec", stats.rps.toFixed(1)],
          ["p50", `${stats.p50.toFixed(0)} ms`],
          ["p95", `${stats.p95.toFixed(0)} ms`],
          ["5xx rate", `${stats.err.toFixed(1)}%`],
        ].map(([k, v]) => (
          <div key={k} className="bg-background px-6 py-3">
            <div className="text-[11px] uppercase tracking-wider text-muted-foreground">{k}</div>
            <div className="font-mono text-xl">{v}</div>
          </div>
        ))}
      </section>

      <section className="border-b border-border px-6 py-3">
        <div className="flex h-12 items-end gap-0.5" aria-label="Requests over the last 60 seconds">
          {buckets.map((b, i) => (
            <div key={i} className="flex flex-1 flex-col justify-end">
              <div className="bg-destructive" style={{ height: `${(b.err / peak) * 48}px` }} />
              <div className="bg-primary/70" style={{ height: `${(b.ok / peak) * 48}px` }} />
            </div>
          ))}
        </div>
        <div className="mt-1 flex justify-between font-mono text-[10px] text-muted-foreground"><span>-60s</span><span>now</span></div>
      </section>

      <section className="flex flex-wrap items-center gap-2 border-b border-border px-6 py-3">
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
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter path, status, region…" aria-label="Search traces"
          className="ml-auto w-64 rounded-md border border-input bg-card px-3 py-1.5 font-mono text-xs outline-hidden focus:border-ring" />
      </section>

      <main className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,1fr)_420px]">
        <div className="max-h-[calc(100vh-280px)] min-h-96 overflow-auto">
          <table className="w-full font-mono text-xs">
            <thead className="sticky top-0 bg-background text-left text-muted-foreground">
              <tr className="border-b border-border">
                <th className="px-6 py-2 font-normal">time</th><th className="font-normal">service</th><th className="font-normal">request</th>
                <th className="font-normal">status</th><th className="pr-6 text-right font-normal">duration</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((t) => (
                <tr key={t.id} onClick={() => setSelectedId(t.id)}
                  className={`row-flash cursor-pointer border-b border-border/50 hover:bg-accent ${selectedId === t.id ? "bg-accent" : ""}`}>
                  <td className="whitespace-nowrap px-6 py-1.5 text-muted-foreground">{new Date(t.time).toLocaleTimeString([], { hour12: false })}.{String(t.time % 1000).padStart(3, "0")}</td>
                  <td><span className="flex items-center gap-1.5"><span className="size-2 rounded-full" style={{ background: SERVICE_COLOR[t.service] }} />{t.service}</span></td>
                  <td className="max-w-0 truncate pr-4"><span className="text-muted-foreground">{t.method}</span> {t.path}</td>
                  <td className={statusClass(t.status)}>{t.status}</td>
                  <td className={`pr-6 text-right ${t.duration > 500 ? "text-warning" : ""}`}>{t.duration.toFixed(1)} ms</td>
                </tr>
              ))}
            </tbody>
          </table>
          {filtered.length === 0 && <p className="p-10 text-center text-sm text-muted-foreground">No traces match these filters.</p>}
        </div>

        <aside className="border-t border-border bg-card p-6 lg:border-t-0 lg:border-l">
          {selected ? (
            <div>
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">Trace detail</h2>
                <button onClick={() => setSelectedId(null)} className="text-xs text-muted-foreground hover:text-foreground">Close</button>
              </div>
              <p className="mt-3 break-all font-mono text-sm"><span className="text-muted-foreground">{selected.method}</span> {selected.path}</p>
              <dl className="mt-4 grid grid-cols-2 gap-3 font-mono text-xs">
                {[["status", <span className={statusClass(selected.status)}>{selected.status}</span>], ["duration", `${selected.duration.toFixed(1)} ms`], ["service", selected.service], ["region", selected.region], ["trace id", selected.id]].map(([k, v]) => (
                  <div key={String(k)}><dt className="text-muted-foreground">{k}</dt><dd className="truncate">{v}</dd></div>
                ))}
              </dl>
              <h3 className="mt-6 mb-2 text-xs uppercase tracking-wider text-muted-foreground">Spans</h3>
              <div className="space-y-1.5">
                {selected.spans.map((s, i) => (
                  <div key={i} className="font-mono text-[11px]">
                    <div className="flex justify-between"><span style={{ paddingLeft: s.depth * 10 }}>{s.name}</span><span className="text-muted-foreground">{s.duration.toFixed(1)} ms</span></div>
                    <div className="relative mt-0.5 h-2 rounded-sm bg-muted">
                      <div className="absolute h-2 rounded-sm" style={{ left: `${(s.start / selected.duration) * 100}%`, width: `${Math.max(1, (s.duration / selected.duration) * 100)}%`, background: SERVICE_COLOR[selected.service] }} />
                    </div>
                  </div>
                ))}
              </div>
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
