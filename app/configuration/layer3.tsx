import { useEffect, useRef, useState } from "react";
import {
  T, labelStyle, inputStyle,
  SectionHeader, Spinner, ProgressLog, SimpleConfirmDialog,
  runWs,
  type ProgressMsg,
} from "./shared";

// ─── Types mirroring workers/services/cloudflare/l3-status.ts ──────────────

type IpListInfo = { id: string; name: string; numItems: number };

type L3AccountStatus = {
  accountId: string;
  accountName: string;
  workerDeployed: boolean;
  kvNamespaceId: string | null;
  lapiUrl: string | null;
  ipListName: string;
  ipListMaxItemsPerList: number;
  managedList: IpListInfo | null;
  allLists: IpListInfo[];
};

type ConsistencyCheckResult = {
  ok: boolean;
  checks: Array<{ name: string; pass: boolean; detail?: string }>;
};

const DEFAULT_LIST_NAME = "cs_list";
const DEFAULT_MAX_ITEMS_PER_LIST = 10000;

function InfoTooltip({ text }: { text: string }) {
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  function handleEnter(e: React.MouseEvent<HTMLSpanElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    setPos({ top: r.bottom + 6, left: r.left + r.width / 2 });
  }
  return (
    <span style={{ display: "inline-flex", alignItems: "center" }} onMouseEnter={handleEnter} onMouseLeave={() => setPos(null)}>
      <span style={{
        width: 13, height: 13, borderRadius: "50%", cursor: "default",
        display: "inline-flex", alignItems: "center", justifyContent: "center",
        background: T.blueBg, border: `1px solid ${T.blueBd}`,
        fontSize: 8, fontWeight: 900, color: T.blue, flexShrink: 0, lineHeight: 1,
      }}>i</span>
      {pos && (
        <div style={{
          position: "fixed", top: pos.top, left: pos.left,
          transform: "translateX(-50%)", zIndex: 9999,
          background: T.text, color: "#fff", borderRadius: 5,
          padding: "7px 10px", fontSize: 10.5, lineHeight: 1.5,
          width: 230, boxShadow: "0 4px 16px rgba(20,24,32,0.22)",
          pointerEvents: "none",
        }}>{text}</div>
      )}
    </span>
  );
}

// ─── Experimental / rate-limit warning banner ────────────────────────────────

function ExperimentalWarningBanner() {
  return (
    <div style={{
      margin: "12px 18px 0", padding: "10px 12px", borderRadius: 5,
      background: T.redBg, border: `1px solid ${T.redBd}`,
      fontSize: 11, color: T.textMid, lineHeight: 1.55,
    }}>
      <strong style={{ color: T.red }}>⚠ Experimental.</strong> Layer 3/4 support is new and still evolving.
      Cloudflare's IP List API has its own rate limits (item-modification quota per time window, plus
      general API request limits) — a misconfigured batch size or a very high-churn decision stream can
      burn through those limits quickly. Keep the batch size conservative, watch your Cloudflare dashboard
      for 429s, and avoid running this alongside other heavy automation against the same account's Lists API.
    </div>
  );
}

// ─── L3 Sync Worker section ──────────────────────────────────────────────────

function L3WorkerSection({
  status, loading, token, accountId, onRefresh,
}: {
  status: L3AccountStatus | null;
  loading: boolean;
  token: string;
  accountId: string | null;
  onRefresh: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [lapiUrl, setLapiUrl] = useState("");
  const [lapiKey, setLapiKey] = useState("");
  const [ipListName, setIpListName] = useState(DEFAULT_LIST_NAME);
  const [ipListMaxItemsPerList, setIpListMaxItemsPerList] = useState(DEFAULT_MAX_ITEMS_PER_LIST);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [showUninstallConfirm, setShowUninstallConfirm] = useState(false);
  const [showUninstallDonePopin, setShowUninstallDonePopin] = useState(false);
  const [progress, setProgress] = useState<ProgressMsg[]>([]);
  const [busy, setBusy] = useState(false);
  const progressId = useRef(0);
  const [checkResult, setCheckResult] = useState<ConsistencyCheckResult | null>(null);
  const [runningCheck, setRunningCheck] = useState(false);

  const didAutoOpen = useRef(false);
  if (!loading && !didAutoOpen.current) {
    didAutoOpen.current = true;
    Promise.resolve().then(() => setOpen(true));
  }

  // Pre-fill the form from the installed worker's settings once known
  const prevDeployed = useRef<boolean | null>(null);
  if (status && status.workerDeployed && prevDeployed.current !== true) {
    prevDeployed.current = true;
    Promise.resolve().then(() => {
      setLapiUrl(status.lapiUrl ?? "");
      setIpListName(status.ipListName);
      setIpListMaxItemsPerList(status.ipListMaxItemsPerList);
      setEditing(false);
    });
  }

  function addProgress(step: string, s: "info" | "success" | "error") {
    setProgress((prev) => [...prev, { id: progressId.current++, step, status: s }]);
  }

  const isDeployed = status?.workerDeployed ?? false;
  const showInstalled = isDeployed && !editing;

  // Per-field dirty flags — drive both the border highlight and the partial
  // update payload (only changed fields are sent; see handleSaveSettings).
  const urlDirty  = editing && isDeployed && lapiUrl.trim() !== (status?.lapiUrl ?? "");
  const keyDirty  = editing && isDeployed && lapiKey.trim() !== "";
  const nameDirty = editing && isDeployed && ipListName.trim() !== status?.ipListName;
  const maxDirty  = editing && isDeployed && ipListMaxItemsPerList !== status?.ipListMaxItemsPerList;
  const isDirty = urlDirty || keyDirty || nameDirty || maxDirty;

  async function handleInstall() {
    if (!accountId || !lapiUrl.trim() || !lapiKey.trim()) return;
    setProgress([]);
    setBusy(true);
    try {
      await runWs({
        op: "install_l3_worker", token, accountId,
        crowdsecApiUrl: lapiUrl.trim(), crowdsecApiKey: lapiKey.trim(),
        ipListName: ipListName.trim() || DEFAULT_LIST_NAME,
        ipListMaxItemsPerList: ipListMaxItemsPerList || DEFAULT_MAX_ITEMS_PER_LIST,
      }, addProgress);
      onRefresh();
    } catch (err: unknown) {
      addProgress(err instanceof Error ? err.message : "Install failed", "error");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveSettings() {
    if (!isDirty || !accountId) return;
    if (urlDirty) {
      try { new URL(lapiUrl.trim()); } catch {
        setSaveError("Invalid URL — expected format: https://your-lapi.example.com");
        return;
      }
    }
    setSaveStatus("saving");
    setSaveError(null);
    try {
      const res = await fetch("/l3-settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          accountId,
          ...(urlDirty  && { lapiUrl: lapiUrl.trim() }),
          ...(keyDirty  && { lapiKey: lapiKey.trim() }),
          ...(nameDirty && { ipListName: ipListName.trim() }),
          ...(maxDirty  && { ipListMaxItemsPerList }),
        }),
      });
      const data = await res.json() as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setSaveStatus("saved");
      setEditing(false);
      onRefresh();
      setTimeout(() => setSaveStatus("idle"), 3000);
    } catch (err: unknown) {
      setSaveError(err instanceof Error ? err.message : "Update failed");
      setSaveStatus("error");
    }
  }

  async function handleUninstall() {
    setShowUninstallConfirm(false);
    if (!accountId) return;
    setProgress([]);
    setBusy(true);
    try {
      await runWs({ op: "uninstall_l3_worker", token, accountId }, addProgress);
      onRefresh();
      setShowUninstallDonePopin(true);
    } catch (err: unknown) {
      addProgress(err instanceof Error ? err.message : "Uninstall failed", "error");
    } finally {
      setBusy(false);
    }
  }

  async function handleRunCheck() {
    if (!accountId) return;
    setRunningCheck(true);
    setCheckResult(null);
    try {
      const res = await fetch(`/l3-consistency-check?accountId=${encodeURIComponent(accountId)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json() as ConsistencyCheckResult & { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setCheckResult(data);
    } catch (err: unknown) {
      setCheckResult({ ok: false, checks: [{ name: "Consistency check", pass: false, detail: err instanceof Error ? err.message : "Failed" }] });
    } finally {
      setRunningCheck(false);
    }
  }

  return (
    <div style={{ borderBottom: `1px solid ${T.border}` }}>
      <SectionHeader
        step={1} title="L3 Sync Worker"
        subtitle={!open && isDeployed ? "crowdsec-decisions-l3-sync-worker" : undefined}
        open={open} onToggle={() => setOpen((o) => !o)}
      />

      <div style={{
        overflow: "hidden",
        maxHeight: open ? "900px" : "0px",
        transition: open ? "max-height 0.3s ease" : "max-height 0.2s ease",
      }}>
        <div style={{ padding: "2px 18px 16px" }}>

          {loading ? (
            <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 0", color: T.textMute, fontSize: 11 }}>
              <Spinner size={10} color={T.orange} />
              Checking L3 deployment status…
            </div>
          ) : showInstalled ? (
            <>
              <div style={{
                padding: "10px 12px", borderRadius: 5,
                border: `1px solid ${T.greenBd}`, background: T.greenBg,
                display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12,
                marginBottom: 10,
              }}>
                <div>
                  <div style={{ fontSize: 11, color: T.green, fontWeight: 700, marginBottom: 3 }}>
                    {status?.lapiUrl}
                  </div>
                  <div style={{ fontSize: 10.5, color: T.textMute }}>
                    list <code>{status?.ipListName}</code> · max {status?.ipListMaxItemsPerList.toLocaleString()} items
                  </div>
                </div>
                <button
                  onClick={() => { setEditing(true); setSaveStatus("idle"); setSaveError(null); }}
                  style={{
                    flexShrink: 0, padding: "4px 11px", borderRadius: 4,
                    border: `1px solid ${T.border}`, background: T.surface,
                    color: T.textMid, fontSize: 10.5, fontWeight: 700,
                    cursor: "pointer", fontFamily: "inherit",
                  }}
                >
                  Edit
                </button>
              </div>
              <button
                onClick={() => setShowUninstallConfirm(true)}
                disabled={busy}
                style={{
                  padding: "5px 11px", borderRadius: 4,
                  border: `1px solid ${T.border}`, background: "transparent",
                  color: T.textMute, fontSize: 10.5, fontWeight: 700,
                  cursor: busy ? "not-allowed" : "pointer", fontFamily: "inherit",
                }}
                onMouseEnter={(e) => { const b = e.currentTarget; b.style.color = T.red; b.style.borderColor = T.redBd; b.style.background = T.redBg; }}
                onMouseLeave={(e) => { const b = e.currentTarget; b.style.color = T.textMute; b.style.borderColor = T.border; b.style.background = "transparent"; }}
              >
                Uninstall L3 Worker
              </button>
            </>
          ) : (
            <>
              {!isDeployed && (
                <div style={{ marginBottom: 10, fontSize: 11, color: T.textMute, lineHeight: 1.5 }}>
                  Deploys an independent sync worker (<code>crowdsec-decisions-l3-sync-worker</code>) that
                  fills a single Cloudflare IP List with CrowdSec decisions, using a dedicated KV namespace
                  for its own sync state. Runs account-wide — no per-zone binding needed.
                </div>
              )}
              {editing && (
                <div style={{ marginBottom: 10, fontSize: 11, color: T.textMute }}>
                  Changing these values and clicking <strong>Save</strong> will update the deployed worker
                  and reset its sync state.
                </div>
              )}

              <div style={{ marginBottom: 12 }}>
                <label style={{ ...labelStyle, display: "block", marginBottom: 5 }}>Endpoint URL</label>
                <input
                  value={lapiUrl}
                  onChange={(e) => setLapiUrl((e.target as HTMLInputElement).value)}
                  placeholder="https://your-lapi.example.com"
                  style={{ ...inputStyle, borderColor: urlDirty ? T.orangeBd : T.border }}
                />
              </div>

              <div style={{ marginBottom: 12 }}>
                <label style={{ ...labelStyle, display: "block", marginBottom: 5 }}>API Key</label>
                <div style={{ position: "relative" }}>
                  <input
                    value={lapiKey}
                    onChange={(e) => setLapiKey((e.target as HTMLInputElement).value)}
                    type={showKey ? "text" : "password"}
                    placeholder={isDeployed ? "Leave blank to keep existing key" : "cs_live_••••••••"}
                    style={{ ...inputStyle, fontFamily: "'JetBrains Mono',monospace", paddingRight: 52, borderColor: keyDirty ? T.orangeBd : T.border }}
                  />
                  <button
                    onClick={() => setShowKey((v) => !v)}
                    style={{
                      position: "absolute", right: 10, top: "50%", transform: "translateY(-50%)",
                      background: "none", border: "none", color: T.textFaint,
                      cursor: "pointer", fontSize: 9, letterSpacing: "0.06em",
                      fontFamily: "inherit", fontWeight: 700, padding: 0,
                    }}
                  >
                    {showKey ? "HIDE" : "SHOW"}
                  </button>
                </div>
              </div>

              <div style={{ display: "flex", gap: 10, marginBottom: 12 }}>
                <div style={{ flex: 1 }}>
                  <label style={{ ...labelStyle, display: "block", marginBottom: 5 }}>IP List Name</label>
                  <input
                    value={ipListName}
                    onChange={(e) => setIpListName((e.target as HTMLInputElement).value)}
                    placeholder={DEFAULT_LIST_NAME}
                    style={{ ...inputStyle, fontFamily: "'JetBrains Mono',monospace", borderColor: nameDirty ? T.orangeBd : T.border }}
                  />
                </div>
                <div style={{ flex: 1 }}>
                  <label style={{ ...labelStyle, display: "flex", alignItems: "center", gap: 5, marginBottom: 5 }}>
                    Max Items per List
                    <InfoTooltip text="Upper bound on how many IPs the worker will push into this list. Keep this conservative — Cloudflare's IP Lists API has its own rate/quota limits, and a very large list increases the risk of hitting them. Raise only once you've confirmed your account's headroom." />
                  </label>
                  <input
                    type="number"
                    value={ipListMaxItemsPerList}
                    onChange={(e) => setIpListMaxItemsPerList(parseInt((e.target as HTMLInputElement).value, 10) || 0)}
                    style={{ ...inputStyle, borderColor: maxDirty ? T.orangeBd : T.border }}
                  />
                </div>
              </div>

              {/* Live preview: does a list with this exact name already exist? */}
              {(() => {
                const allLists = status?.allLists ?? [];
                const typedName = ipListName.trim() || DEFAULT_LIST_NAME;
                const existing = allLists.find((l) => l.name === typedName);
                return (
                  <div style={{ marginBottom: 12, fontSize: 10.5, color: T.textMute }}>
                    {existing ? (
                      <div style={{
                        background: T.panel, borderRadius: 5, border: `1px solid ${T.border}`,
                        padding: "6px 9px", display: "flex", justifyContent: "space-between",
                        fontFamily: "'JetBrains Mono',monospace",
                      }}>
                        <span style={{ color: T.text }}>{existing.name}</span>
                        <span style={{ color: T.textFaint }}>{existing.numItems.toLocaleString()} items (existing — will be reused)</span>
                      </div>
                    ) : (
                      <div>No list named <code>{typedName}</code> exists yet — create it in the IP List section below before installing.</div>
                    )}
                  </div>
                );
              })()}

              {saveError && (
                <div style={{ fontSize: 11, color: T.red, marginBottom: 8 }}>✗ {saveError}</div>
              )}

              <div style={{ display: "flex", gap: 8 }}>
                {editing && (
                  <button
                    onClick={() => { setEditing(false); setLapiKey(""); setSaveError(null); }}
                    style={{
                      padding: "7px 12px", borderRadius: 5,
                      border: `1px solid ${T.border}`, background: "transparent",
                      color: T.textMute, fontSize: 11, fontWeight: 600,
                      cursor: "pointer", fontFamily: "inherit",
                    }}
                  >
                    Cancel
                  </button>
                )}
                <button
                  onClick={editing ? handleSaveSettings : handleInstall}
                  disabled={busy || (editing ? !isDirty || saveStatus === "saving" : !lapiUrl.trim() || !lapiKey.trim())}
                  style={{
                    padding: "7px 14px", borderRadius: 5, border: "none",
                    background: T.orange, color: "#fff",
                    fontSize: 11, fontWeight: 700,
                    cursor: busy ? "not-allowed" : "pointer",
                    opacity: (editing ? !isDirty : !lapiUrl.trim() || !lapiKey.trim()) ? 0.5 : 1,
                    fontFamily: "inherit", display: "flex", alignItems: "center", gap: 6,
                  }}
                >
                  {(busy || saveStatus === "saving") && <Spinner size={9} color="#fff" />}
                  {editing ? (saveStatus === "saving" ? "Saving…" : "Save") : (busy ? "Installing…" : "Install L3 Worker")}
                </button>
              </div>
            </>
          )}

          {progress.length > 0 && <ProgressLog messages={progress} />}

          {!loading && (
            <div style={{ marginTop: 14, paddingTop: 12, borderTop: `1px solid ${T.border}` }}>
              <button
                onClick={handleRunCheck}
                disabled={runningCheck || !accountId}
                style={{
                  padding: "6px 12px", borderRadius: 5,
                  border: `1px solid ${T.border}`, background: T.surface,
                  color: T.textMid, fontSize: 11, fontWeight: 700,
                  cursor: runningCheck ? "not-allowed" : "pointer", fontFamily: "inherit",
                  display: "flex", alignItems: "center", gap: 6, marginBottom: 10,
                }}
              >
                {runningCheck && <Spinner size={9} />}
                {runningCheck ? "Running…" : "Run consistency check"}
              </button>

              {checkResult && (
                <div style={{
                  borderRadius: 5, border: `1px solid ${T.border}`, background: T.panel,
                  padding: "8px 12px", fontSize: 11,
                }}>
                  {checkResult.checks.map((ch, i) => (
                    <div key={i} style={{
                      display: "flex", alignItems: "flex-start", gap: 6, marginBottom: 4,
                      color: ch.pass ? T.green : T.red,
                    }}>
                      <span style={{ flexShrink: 0 }}>{ch.pass ? "✓" : "✗"}</span>
                      <span>
                        <span style={{ color: T.text }}>{ch.name}</span>
                        {ch.detail && <span style={{ color: T.textMute }}> — {ch.detail}</span>}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {showUninstallConfirm && (
        <SimpleConfirmDialog
          title="Uninstall L3 Worker"
          note="Removes the L3 sync worker and its dedicated KV namespace. The Cloudflare IP List it was managing is left exactly as it is — it's up to you to decide what to do with it (keep, reuse, or delete manually)."
          action="Uninstall"
          onConfirm={handleUninstall}
          onCancel={() => setShowUninstallConfirm(false)}
        />
      )}

      {showUninstallDonePopin && (
        <SimpleConfirmDialog
          title="L3 Worker uninstalled"
          note="The L3 worker and its KV namespace were removed. The IP List it was managing was left untouched — it's up to you to decide what to do with it (keep, reuse, or delete manually)."
          action="OK"
          destructive={false}
          onConfirm={() => setShowUninstallDonePopin(false)}
          onCancel={() => setShowUninstallDonePopin(false)}
        />
      )}
    </div>
  );
}

// ─── Layer 3 tab root ─────────────────────────────────────────────────────────

export function Layer3Tab({ token, tokenValid }: { token: string; tokenValid: boolean }) {
  const [status, setStatus] = useState<L3AccountStatus | null>(null);
  const [loading, setLoading] = useState(false);

  function refresh() {
    if (!token.trim()) return;
    setLoading(true);
    fetch("/l3-status", { headers: { Authorization: `Bearer ${token.trim()}` } })
      .then((r) => r.json() as Promise<{ accounts?: L3AccountStatus[] }>)
      .then((d) => setStatus(d.accounts?.[0] ?? null))
      .catch(() => setStatus(null))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    if (tokenValid) refresh();
    else setStatus(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tokenValid, token]);

  return (
    <>
      <ExperimentalWarningBanner />
      <L3WorkerSection
        status={status} loading={loading} token={token}
        accountId={status?.accountId ?? null} onRefresh={refresh}
      />
    </>
  );
}
