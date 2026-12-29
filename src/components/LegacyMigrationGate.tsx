"use client";

import { useEffect, useState, type ReactNode } from "react";
import { apiJson, jsonRequest } from "@/lib/clientApi";
import { deleteVerifiedLegacyDatabase, hasLegacySessionDatabase, readIndexedDbSnapshot } from "@/lib/legacySessionSnapshot";
import { PersistenceError } from "@/lib/persistenceErrors";
import type { MigrationVerifyResult } from "@/types/persistence";

export default function LegacyMigrationGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<"checking" | "check-error" | "legacy" | "ready">("checking");
  const [checkAttempt, setCheckAttempt] = useState(0);
  const [progress, setProgress] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    hasLegacySessionDatabase().then((found) => {
      if (active) setState(found ? "legacy" : "ready");
    }).catch((cause: unknown) => {
      if (!active) return;
      setState("check-error");
      setError(cause instanceof Error ? cause.message : "Không thể kiểm tra dữ liệu phiên cũ.");
    });
    return () => { active = false; };
  }, [checkAttempt]);

  async function migrate() {
    if (running) return;
    setRunning(true);
    setError("");
    setProgress("Đang đọc dữ liệu phiên cũ…");
    let verified = false;
    try {
      const snapshot = await readIndexedDbSnapshot();
      const body = new FormData();
      const assets = snapshot.assets.map(({ blob, ...metadata }, index) => {
        body.append(`asset-${index}`, blob, metadata.fileName);
        return metadata;
      });
      body.set("snapshot", JSON.stringify({ ...snapshot, assets }));
      setProgress("Đang nhập SQLite, tải tệp lên Drive và xác minh…");
      const { verification, snapshotHash } = await apiJson<{ verification: MigrationVerifyResult; snapshotHash?: string }>(
        "/api/migration/import",
        { method: "POST", body },
      );
      if (!verification?.ok || !verification.cutoverReady) throw new PersistenceError("migration_verification_failed", "Máy chủ chưa xác nhận xác minh thành công.");
      const { targetRevision } = verification;
      if (!snapshotHash || !targetRevision) throw new PersistenceError("migration_verification_failed", "Máy chủ chưa trả về mã xác nhận dữ liệu di chuyển.");
      verified = true;
      setProgress("Đã xác minh; đang dọn kho dữ liệu cũ…");
      await deleteVerifiedLegacyDatabase(
        snapshot,
        () => setProgress("Đã xác minh. Đóng các tab ứng dụng cũ để hoàn tất chuyển đổi."),
        globalThis.indexedDB,
        {
          // Runs after the locked read-side recheck succeeds and before destructive
          // local deletion; the server only then treats migrated rows as final data.
          beforeDelete: async () => {
            await apiJson("/api/migration/import", jsonRequest("POST", { mode: "finalize", snapshotHash, targetRevision }));
          },
        },
      );
      setProgress(`Đã chuyển ${verification.counts.source.sessions} phiên và ${verification.readableDriveFiles} tệp. Ứng dụng đang dùng SQLite và Drive.`);
      setState("ready");
    } catch (cause) {
      setProgress("");
      const prefix = verified ? "Đã xác minh bản sao, nhưng chưa hoàn tất chuyển đổi." : "Chưa chuyển đổi; dữ liệu trình duyệt cũ được giữ nguyên.";
      const detail = cause instanceof PersistenceError ? `[${cause.code}] ${cause.message}` : cause instanceof Error ? cause.message : "Lỗi không xác định.";
      setError(`${prefix} ${detail}`);
    } finally {
      setRunning(false);
    }
  }

  if (state === "ready") return <>{progress && <p role="status" className="rounded-xl bg-white p-4 text-sm">{progress}</p>}{children}</>;
  return (
    <section aria-labelledby="migration-heading" className="space-y-3 rounded-3xl border border-stone-200 bg-white p-5">
      <h2 id="migration-heading" className="font-semibold">Di chuyển phiên cũ</h2>
      {state === "checking" && <p role="status">Đang kiểm tra dữ liệu phiên cũ…</p>}
      {state === "legacy" && <>
        <p className="text-sm text-stone-700">Đóng các tab đang chạy phiên bản cũ. Ứng dụng sẽ giữ dữ liệu trình duyệt cũ cho tới khi xác minh được bản sao trên SQLite và Drive.</p>
        <button type="button" disabled={running} className="rounded-lg bg-stone-900 px-3 py-2 text-sm text-white disabled:opacity-50" onClick={() => void migrate()}>
          {error ? "Thử di chuyển lại" : "Di chuyển và xác minh"}
        </button>
      </>}
      {state === "check-error" && <button type="button" className="rounded-lg bg-stone-900 px-3 py-2 text-sm text-white" onClick={() => {
        setState("checking"); setError(""); setCheckAttempt((value) => value + 1);
      }}>Kiểm tra lại</button>}
      {progress && <p role="status" className="text-sm">{progress}</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    </section>
  );
}
