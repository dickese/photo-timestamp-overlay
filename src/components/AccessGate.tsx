"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  AUTH_REQUIRED_EVENT,
  clearOwnerToken,
  fetchAccessConfig,
  getOwnerToken,
  setOwnerToken,
} from "@/lib/clientApi";
import { PersistenceError } from "@/lib/persistenceErrors";

type GateStatus = "checking" | "check-error" | "locked" | "ready";

function describeError(cause: unknown): string {
  if (cause instanceof PersistenceError) return cause.message;
  if (cause instanceof Error && cause.message) return cause.message;
  return "Không kiểm tra được truy cập máy chủ.";
}

function TokenForm({
  token,
  submitting,
  error,
  onTokenChange,
  onSubmit,
}: {
  token: string;
  submitting: boolean;
  error: string;
  onTokenChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <form onSubmit={onSubmit} className="space-y-3">
      <div>
        <label
          htmlFor="owner-access-token"
          className="block text-sm font-medium text-stone-800"
        >
          Mã truy cập chủ sở hữu
        </label>
        <input
          id="owner-access-token"
          name="owner-access-token"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={token}
          onChange={(event) => onTokenChange(event.target.value)}
          className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-3 py-2 font-mono text-sm text-stone-900 outline-none focus:border-stone-500 focus:ring-2 focus:ring-stone-300"
        />
        <p className="mt-1 text-xs text-stone-500">
          Mã chỉ được lưu trong sessionStorage của tab hiện tại và gửi qua header
          Authorization: Bearer.
        </p>
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={submitting || token.trim().length === 0}
        className="rounded-lg bg-stone-900 px-3 py-2 text-sm text-white disabled:opacity-50"
      >
        {submitting ? "Đang kiểm tra…" : "Mở khóa"}
      </button>
    </form>
  );
}

/**
 * Browser owner-token gate. `authRequired` comes from the dynamic server render
 * (`await connection()` in `page.tsx`), so no request is made when auth is off.
 * The token lives in sessionStorage only and is attached by `clientApi.ts`.
 */
export default function AccessGate({
  authRequired,
  children,
}: {
  authRequired: boolean;
  children: ReactNode;
}) {
  const [status, setStatus] = useState<GateStatus>(
    authRequired ? "checking" : "ready",
  );
  const [unlockedOnce, setUnlockedOnce] = useState(!authRequired);
  const [token, setToken] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const unlockedRef = useRef(!authRequired);

  useEffect(() => {
    if (!authRequired) return;
    let active = true;
    const stored = getOwnerToken();
    // Probe /api/config with the stored token (if any). A 401 auth_required
    // simply means the owner must sign in; no state is set synchronously here.
    fetchAccessConfig()
      .then((config) => {
        if (!active) return;
        if (!config.authRequired || config.authenticated) {
          unlockedRef.current = true;
          setStatus("ready");
          setUnlockedOnce(true);
        } else {
          if (stored) clearOwnerToken();
          setToken("");
          setStatus("locked");
          if (stored) setError("Mã truy cập không đúng.");
        }
      })
      .catch((cause: unknown) => {
        if (!active) return;
        if (cause instanceof PersistenceError && cause.code === "auth_required") {
          if (stored) clearOwnerToken();
          setToken("");
          setStatus("locked");
          if (stored) setError("Mã truy cập không đúng.");
        } else {
          setStatus("check-error");
          setError(describeError(cause));
        }
      });
    return () => {
      active = false;
    };
  }, [authRequired, attempt]);

  useEffect(() => {
    const onAuthRequired = () => {
      if (!unlockedRef.current) return;
      setError("Phiên truy cập đã hết hiệu lực hoặc mã đã thay đổi. Nhập lại mã chủ sở hữu để tiếp tục.");
      setStatus("locked");
    };
    window.addEventListener(AUTH_REQUIRED_EVENT, onAuthRequired);
    return () => window.removeEventListener(AUTH_REQUIRED_EVENT, onAuthRequired);
  }, []);

  async function unlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const candidate = token.trim();
    if (!candidate || submitting) return;
    setSubmitting(true);
    setError("");
    try {
      const config = await fetchAccessConfig(candidate);
      if (config.authRequired && !config.authenticated) {
        setError("Mã truy cập không đúng.");
        return;
      }
      setOwnerToken(config.authRequired ? candidate : "");
      setToken("");
      unlockedRef.current = true;
      setStatus("ready");
      setUnlockedOnce(true);
    } catch (cause) {
      if (cause instanceof PersistenceError && cause.code === "auth_required") {
        setError("Mã truy cập không đúng.");
      } else {
        setError(describeError(cause));
      }
    } finally {
      setSubmitting(false);
    }
  }

  const effectiveStatus: GateStatus = authRequired ? status : "ready";
  const canShowChildren = !authRequired || unlockedOnce;

  if (effectiveStatus === "ready") return <>{children}</>;

  if (effectiveStatus === "checking") {
    return (
      <p
        role="status"
        className="rounded-3xl border border-stone-200 bg-white p-5 text-sm text-stone-600"
      >
        Đang kiểm tra truy cập máy chủ…
      </p>
    );
  }

  if (effectiveStatus === "check-error") {
    return (
      <section
        role="alert"
        className="space-y-3 rounded-3xl border border-stone-200 bg-white p-5"
      >
        <h2 className="font-semibold text-stone-900">
          Không kiểm tra được truy cập máy chủ
        </h2>
        <p className="text-sm text-red-700">{error}</p>
        <button
          type="button"
          className="rounded-lg bg-stone-900 px-3 py-2 text-sm text-white"
          onClick={() => {
            setStatus("checking");
            setError("");
            setAttempt((value) => value + 1);
          }}
        >
          Thử lại
        </button>
      </section>
    );
  }

  const form = (
    <TokenForm
      token={token}
      submitting={submitting}
      error={error}
      onTokenChange={setToken}
      onSubmit={(event) => void unlock(event)}
    />
  );

  if (canShowChildren) {
    return (
      <>
        {children}
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/40 p-4">
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="access-heading"
            className="w-full max-w-md space-y-3 rounded-3xl border border-stone-200 bg-white p-5 shadow-xl"
          >
            <h2 id="access-heading" className="font-semibold text-stone-900">
              Truy cập máy chủ
            </h2>
            <p className="text-sm text-stone-600">
              Cần mã truy cập chủ sở hữu để tiếp tục. Dữ liệu đang soạn vẫn được
              giữ tạm trong bộ nhớ trình duyệt.
            </p>
            {form}
          </section>
        </div>
      </>
    );
  }

  return (
    <section
      aria-labelledby="access-heading"
      className="space-y-3 rounded-3xl border border-stone-200 bg-white p-5"
    >
      <h2 id="access-heading" className="font-semibold text-stone-900">
        Truy cập máy chủ
      </h2>
      <p className="text-sm text-stone-600">
        Máy chủ yêu cầu mã truy cập chủ sở hữu. Mã chỉ được lưu trong
        sessionStorage của tab này và gửi qua header Authorization: Bearer.
      </p>
      {form}
    </section>
  );
}
