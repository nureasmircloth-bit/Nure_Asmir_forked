"use client";

import { useState } from "react";
import { useLockedAction } from "@/lib/use-locked-action";

export function ConfirmButton({ email, token }: { email: string; token: string }) {
  const action = useLockedAction();
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");

  async function run() {
    await action.run(async () => {
      setError("");
      try {
        const response = await fetch("/api/newsletter/confirm", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ e: email, t: token }) });
        const result = (await response.json().catch(() => ({}))) as { error?: string };
        if (response.ok) setDone(true);
        else setError(result.error ?? "Something went wrong. Please try again.");
      } catch {
        setError("Could not reach the server. Please try again.");
      }
    });
  }

  if (done) return <p role="status">Thank you. You are on the list.</p>;
  return (
    <div>
      <button type="button" className="button button-dark" onClick={run} disabled={action.pending} aria-busy={action.pending}>
        {action.pending ? <span className="spinner spinner-light" aria-label="Working" /> : "Yes, add me to the list"}
      </button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
