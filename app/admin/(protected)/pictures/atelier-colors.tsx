"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useLockedAction } from "@/lib/use-locked-action";
import { callApi, useToast } from "../../_ui/client";

const DEFAULTS = { bg: "#14100b", text: "#f6efe4", accent: "#b08d57" };
type Colours = { bg: string; text: string; accent: string };

/** Colours of the closing "Tailoring for the few" section, with a live preview of the picture, words and button. */
export function AtelierColors({ saved, photoUrl }: { saved: Colours; photoUrl: string | null }) {
  const router = useRouter();
  const toast = useToast();
  const save = useLockedAction();
  const [colours, setColours] = useState<Colours>(saved);
  const shown = { bg: colours.bg || DEFAULTS.bg, text: colours.text || DEFAULTS.text, accent: colours.accent || DEFAULTS.accent };
  const changed = colours.bg !== saved.bg || colours.text !== saved.text || colours.accent !== saved.accent;

  async function send(next: Colours) {
    await save.run(async () => {
      const result = await callApi("/api/admin/atelier", "POST", next);
      if (result.ok) {
        toast("Colours saved. They are live on your website.", "good");
        router.refresh();
      } else toast(result.error, "bad");
    });
  }

  const field = (key: keyof Colours, label: string) => (
    <label style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 14 }}>
      <input type="color" value={shown[key]} onChange={(event) => setColours((c) => ({ ...c, [key]: event.target.value }))} aria-label={label} style={{ width: 44, height: 34, padding: 0, border: "1px solid var(--border)", background: "none" }} />
      <span style={{ flex: 1 }}>{label}</span>
      <code style={{ fontSize: 12 }}>{colours[key] || "built-in"}</code>
    </label>
  );

  return (
    <section className="a-card" style={{ marginTop: 18 }}>
      <header className="a-card-head">
        <h2 style={{ fontSize: 16 }}>Colours of the “Tailoring for the few” section</h2>
      </header>
      <div className="a-card-pad" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 22 }}>
        <div style={{ display: "grid", gap: 12, alignContent: "start" }}>
          {field("bg", "Background")}
          {field("text", "Words")}
          {field("accent", "Button edge and small heading")}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" className="a-btn a-btn-primary a-btn-sm" disabled={save.pending || !changed} onClick={() => void send(colours)}>
              Save colours
            </button>
            <button type="button" className="a-btn a-btn-sm" disabled={save.pending} onClick={() => { const none = { bg: "", text: "", accent: "" }; setColours(none); void send(none); }}>
              Back to built-in look
            </button>
          </div>
          <small className="a-muted">Words that would be hard to read on the chosen background are changed automatically on the website.</small>
        </div>
        <div aria-label="Preview" style={{ background: shown.bg, color: shown.text, padding: 18, display: "grid", gridTemplateColumns: "90px 1fr", gap: 14, alignItems: "center" }}>
          <div style={{ aspectRatio: "3 / 4", background: "rgba(255,255,255,.08)", overflow: "hidden" }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {photoUrl ? <img src={photoUrl} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : null}
          </div>
          <div>
            <p style={{ margin: "0 0 6px", fontSize: 9, letterSpacing: ".25em", textTransform: "uppercase", color: shown.accent }}>By appointment</p>
            <p style={{ margin: "0 0 10px", fontFamily: "var(--font-voice, serif)", fontSize: 22, lineHeight: 1.1 }}>Tailoring for the few.</p>
            <span style={{ display: "inline-block", border: `1px solid ${shown.accent}`, padding: "7px 10px", fontSize: 9, letterSpacing: ".2em", textTransform: "uppercase" }}>Book a private fitting</span>
          </div>
        </div>
      </div>
    </section>
  );
}
