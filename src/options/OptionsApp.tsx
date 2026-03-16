import { useEffect, useState } from "react";
import { runtimeRequest } from "@/lib/runtime";
import type { DashboardSnapshot } from "@/lib/types";

function downloadJson(filename: string, content: string): void {
  const blob = new Blob([content], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function OptionsApp() {
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [message, setMessage] = useState("Use export/import to back up this browser's local SortIG data.");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    runtimeRequest({ type: "GET_SNAPSHOT" }).then((response) => {
      if (response.ok && "snapshot" in response) {
        setSnapshot(response.snapshot);
      }
    });
  }, []);

  async function exportBackup() {
    setBusy(true);
    try {
      const response = await runtimeRequest({ type: "EXPORT_DATA" });
      if (!response.ok) {
        throw new Error(response.error);
      }
      const payload = "result" in response ? String(response.result ?? "") : "";
      downloadJson(`sortig-backup-${Date.now()}.json`, payload);
      setMessage("Exported a local backup.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not export backup.");
    } finally {
      setBusy(false);
    }
  }

  async function importBackup(file: File | null) {
    if (!file) {
      return;
    }
    setBusy(true);
    try {
      const payload = await file.text();
      const response = await runtimeRequest({ type: "IMPORT_DATA", payload });
      if (!response.ok) {
        throw new Error(response.error);
      }
      setMessage("Imported backup data.");
      const snapshotResponse = await runtimeRequest({ type: "GET_SNAPSHOT" });
      if (snapshotResponse.ok && "snapshot" in snapshotResponse) {
        setSnapshot(snapshotResponse.snapshot);
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not import backup.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="shell">
      <section className="hero">
        <h1>SortIG Settings</h1>
        <p>Back up your local library, review storage counts, and restore from a previous export.</p>
        <div className="muted">{message}</div>
      </section>
      <section className="card">
        <h2>Backup</h2>
        <div className="inline-actions">
          <button disabled={busy} onClick={() => void exportBackup()}>
            Export Local Data
          </button>
          <label className="ghost" style={{ display: "inline-flex", alignItems: "center", padding: "0.7rem 1rem", borderRadius: "999px" }}>
            Import Backup
            <input
              hidden
              type="file"
              accept="application/json"
              onChange={(event) => void importBackup(event.target.files?.[0] ?? null)}
            />
          </label>
        </div>
        <div className="meta">
          Local-first by default. Reel metadata stays in this browser profile unless you explicitly export it.
        </div>
      </section>
      {snapshot && (
        <section className="card">
          <h2>Local State</h2>
          <div className="stats">
            <div className="stat">
              <strong>{snapshot.items.length}</strong>
              <span className="muted">Items</span>
            </div>
            <div className="stat">
              <strong>{snapshot.folders.length}</strong>
              <span className="muted">Folders</span>
            </div>
            <div className="stat">
              <strong>{snapshot.suggestions.length}</strong>
              <span className="muted">Suggestions</span>
            </div>
            <div className="stat">
              <strong>{snapshot.syncJobs.length}</strong>
              <span className="muted">Sync jobs</span>
            </div>
            <div className="stat">
              <strong>{snapshot.importJobs.length}</strong>
              <span className="muted">Import jobs</span>
            </div>
          </div>
        </section>
      )}
      <section className="card">
        <h2>Docs</h2>
        <div className="meta">Repo docs include privacy, release packaging, and a manual smoke checklist:</div>
        <div className="pill-row">
          <span>README.md</span>
          <span>PRIVACY.md</span>
          <span>RELEASE.md</span>
          <span>docs/manual-smoke.md</span>
        </div>
      </section>
    </div>
  );
}
