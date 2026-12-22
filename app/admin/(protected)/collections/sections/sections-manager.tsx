"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { cropImageClientSide, processImageClientSide } from "@/lib/client-image-processing";
import { ImageCropper } from "../../campaign/image-cropper";
import { useToast } from "../../../_ui/client";

/** The wide picture beside a section's words: the same shape the shop shows it in. */
const SECTION_ASPECT = 21 / 9;

type PixelCrop = { x: number; y: number; width: number; height: number };
type Category = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  parentId: string | null;
  status: string;
  sortOrder: number;
  imageUrl: string | null;
  heroImageUrl: string | null;
  liveProducts: number;
};
/** A picture chosen but not saved yet: the cut-out the owner made, and a small copy of it for the preview. */
type Pending = { file: File; crop: PixelCrop | null; previewUrl: string | null };

async function request(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch {
    return new Response(JSON.stringify({ error: "Could not reach the server. Check your internet and try again." }), { status: 503, headers: { "Content-Type": "application/json" } });
  }
}

async function smallPreview(file: File, crop: PixelCrop): Promise<string> {
  const bitmap = await cropImageClientSide(file, crop);
  const width = 640;
  const height = Math.max(1, Math.round((bitmap.height / bitmap.width) * width));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas unavailable");
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  return canvas.toDataURL("image/webp", 0.8);
}

export function SectionsManager() {
  const toast = useToast();
  const say = useCallback((text: string, bad = false) => toast(text, bad ? "bad" : "good"), [toast]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [parentId, setParentId] = useState("");
  const [words, setWords] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<Record<string, Pending>>({});
  const [cropping, setCropping] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const response = await request("/api/admin/categories");
    const body = (await response.json().catch(() => ({}))) as { categories?: Category[]; error?: string };
    if (!response.ok || !body.categories) {
      say(body.error ?? "The categories could not be loaded.", true);
      return;
    }
    setCategories(body.categories);
    setWords((current) => {
      const next = { ...current };
      for (const category of body.categories ?? []) if (!(category.id in next)) next[category.id] = category.description ?? "";
      return next;
    });
    setLoaded(true);
  }, [say]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
  }, [refresh]);

  const parents = useMemo(() => categories.filter((category) => categories.some((other) => other.parentId === category.id)), [categories]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!parentId && parents.length) setParentId(parents[0].id);
  }, [parents, parentId]);

  const sections = useMemo(
    () => categories.filter((category) => category.parentId === parentId).sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)),
    [categories, parentId],
  );
  const parent = categories.find((category) => category.id === parentId);

  /** Gives the sections the numbers 0, 1, 2… in the new order (some may share a number today, so a plain swap would do nothing). */
  async function move(id: string, direction: -1 | 1) {
    const index = sections.findIndex((section) => section.id === id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= sections.length) return;
    const order = sections.map((section) => section.id);
    [order[index], order[target]] = [order[target], order[index]];
    setBusy(id);
    // The preview moves at once; the server catches up behind it.
    setCategories((all) => all.map((category) => (order.includes(category.id) ? { ...category, sortOrder: order.indexOf(category.id) } : category)));
    const results = await Promise.all(
      order.map((sectionId, position) =>
        request(`/api/admin/categories/${sectionId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sortOrder: position }) }),
      ),
    );
    setBusy(null);
    if (results.every((response) => response.ok)) say("Order saved.");
    else {
      say("The order could not be saved. Try again.", true);
      await refresh();
    }
  }

  async function saveWords(category: Category) {
    setBusy(category.id);
    const response = await request(`/api/admin/categories/${category.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ description: (words[category.id] ?? "").trim() }) });
    setBusy(null);
    if (response.ok) {
      say("Words saved.");
      await refresh();
    } else say("The words could not be saved.", true);
  }

  function pick(id: string, file: File | null) {
    if (!file) return;
    setPending((all) => ({ ...all, [id]: { file, crop: null, previewUrl: null } }));
    setCropping(id);
  }

  async function confirmCrop(crop: PixelCrop) {
    const id = cropping;
    setCropping(null);
    const chosen = id ? pending[id] : undefined;
    if (!id || !chosen) return;
    setPending((all) => ({ ...all, [id]: { ...chosen, crop } }));
    try {
      const previewUrl = await smallPreview(chosen.file, crop);
      setPending((all) => (all[id] ? { ...all, [id]: { ...all[id], previewUrl } } : all));
    } catch {
      // The preview is a nicety; the saved picture does not depend on it.
    }
  }

  function discard(id: string) {
    setPending((all) => {
      const next = { ...all };
      delete next[id];
      return next;
    });
  }

  async function savePicture(category: Category) {
    const chosen = pending[category.id];
    if (!chosen?.crop) return;
    setBusy(category.id);
    try {
      const bitmap = await cropImageClientSide(chosen.file, chosen.crop);
      const processed = await processImageClientSide(bitmap);
      if (!processed) throw new Error("The picture could not be prepared.");
      const form = new FormData();
      form.set("altText", category.name);
      form.set("heroFile", processed.variants[processed.variants.length - 1].blob, "category-hero.webp");
      form.set("heroblurDataUrl", processed.blurDataUrl);
      form.set("herovariantWidths", JSON.stringify(processed.variants.map((variant) => variant.width)));
      for (const variant of processed.variants) form.set(`herovariant_${variant.width}`, variant.blob, `herovariant-${variant.width}.webp`);
      const response = await request(`/api/admin/categories/${category.id}/image`, { method: "POST", body: form });
      const result = (await response.json().catch(() => ({}))) as { error?: string };
      if (response.ok) {
        say("Picture saved.");
        discard(category.id);
        await refresh();
      } else say(result.error ?? "The picture could not be saved.", true);
    } catch {
      say("Something went wrong with the picture. Check your connection and try again.", true);
    } finally {
      setBusy(null);
    }
  }

  async function removePicture(category: Category) {
    if (!window.confirm(`Remove the picture of “${category.name}”? The section then shows only its words.`)) return;
    setBusy(category.id);
    const response = await request(`/api/admin/categories/${category.id}/image?target=hero`, { method: "DELETE" });
    setBusy(null);
    if (response.ok) {
      say("Picture removed.");
      await refresh();
    } else say("The picture could not be removed.", true);
  }

  if (!loaded) return <p className="a-muted">Loading…</p>;
  if (!parents.length) {
    return (
      <section className="a-card">
        <div className="a-card-pad">
          <p>No category has categories inside it yet. Put one category inside another (for example Formal Shirts inside Shirts) in <a href="/admin/collections">Categories</a>, then come back here.</p>
        </div>
      </section>
    );
  }

  const croppingFile = cropping ? pending[cropping]?.file : undefined;
  const pictureOf = (category: Category) => pending[category.id]?.previewUrl ?? category.heroImageUrl ?? category.imageUrl;

  return (
    <div className="a-sec-layout">
      <div>
        <div className="a-card" style={{ marginBottom: 16 }}>
          <div className="a-card-pad">
            <label htmlFor="sec-parent" style={{ display: "block", marginBottom: 6, fontWeight: 600 }}>
              Main category
            </label>
            <select id="sec-parent" value={parentId} onChange={(event) => setParentId(event.target.value)}>
              {parents.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                </option>
              ))}
            </select>
            {parent && (
              <p className="a-muted" style={{ marginTop: 8 }}>
                <a href={`/collections/${parent.slug}`} target="_blank" rel="noreferrer">
                  Open this page on the website
                </a>
              </p>
            )}
          </div>
        </div>

        {sections.map((section, index) => {
          const chosen = pending[section.id];
          const working = busy === section.id;
          return (
            <section key={section.id} className="a-card" style={{ marginBottom: 14 }}>
              <header className="a-card-head">
                <h2>
                  {index + 1}. {section.name}
                  {section.status !== "active" && <span className="a-badge" style={{ marginLeft: 10 }}>Hidden</span>}
                </h2>
                <div style={{ display: "flex", gap: 6 }}>
                  <button type="button" className="a-btn a-btn-sm" aria-label={`Move ${section.name} up`} disabled={index === 0 || busy !== null} onClick={() => void move(section.id, -1)}>
                    ↑ Up
                  </button>
                  <button type="button" className="a-btn a-btn-sm" aria-label={`Move ${section.name} down`} disabled={index === sections.length - 1 || busy !== null} onClick={() => void move(section.id, 1)}>
                    ↓ Down
                  </button>
                </div>
              </header>
              <div className="a-card-pad">
                <p className="a-muted" style={{ marginTop: 0 }}>
                  {section.liveProducts} product{section.liveProducts === 1 ? "" : "s"} on the website{section.liveProducts === 0 ? " (a section with no products is not shown)" : ""}
                </p>
                <label htmlFor={`words-${section.id}`} style={{ display: "block", fontWeight: 600, marginBottom: 6 }}>
                  A few words
                </label>
                <textarea id={`words-${section.id}`} rows={3} value={words[section.id] ?? ""} onChange={(event) => setWords((all) => ({ ...all, [section.id]: event.target.value }))} placeholder="One or two sentences about this section" />
                <div style={{ display: "flex", gap: 8, margin: "8px 0 16px" }}>
                  <button type="button" className="a-btn a-btn-sm" disabled={working || (words[section.id] ?? "") === (section.description ?? "")} onClick={() => void saveWords(section)}>
                    Save words
                  </button>
                </div>

                <p style={{ fontWeight: 600, margin: "0 0 6px" }}>Picture (wide)</p>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                  <label className="a-btn a-btn-sm" style={{ cursor: "pointer" }}>
                    {section.heroImageUrl || chosen ? "Choose another" : "Choose picture"}
                    <input type="file" hidden accept="image/jpeg,image/png,image/webp,image/avif" onChange={(event) => { pick(section.id, event.target.files?.[0] ?? null); event.target.value = ""; }} />
                  </label>
                  {chosen?.crop && (
                    <>
                      <button type="button" className="a-btn a-btn-primary a-btn-sm" disabled={working} onClick={() => void savePicture(section)}>
                        {working ? "Saving…" : "Save picture"}
                      </button>
                      <button type="button" className="a-btn a-btn-sm" disabled={working} onClick={() => discard(section.id)}>
                        Cancel
                      </button>
                    </>
                  )}
                  {!chosen && section.heroImageUrl && (
                    <button type="button" className="a-btn a-btn-sm" disabled={working} onClick={() => void removePicture(section)}>
                      Remove picture
                    </button>
                  )}
                </div>
                {chosen?.crop && <p className="a-muted" style={{ marginBottom: 0 }}>Not saved yet. The preview shows how it will look. Press “Save picture” to put it on the website.</p>}
                {!section.heroImageUrl && !chosen && section.imageUrl && <p className="a-muted" style={{ marginBottom: 0 }}>No wide picture yet, so the category’s tall cover picture is used.</p>}
              </div>
            </section>
          );
        })}
      </div>

      <aside className="a-sec-preview" aria-label="Preview of the category page">
        <p className="a-sec-preview-title">Preview: {parent?.name}</p>
        <div className="a-sec-preview-page">
          {sections.map((section) => {
            const picture = pictureOf(section);
            return (
              <div key={section.id} className="a-sec-block" style={section.liveProducts === 0 ? { opacity: 0.45 } : undefined}>
                <div className="a-sec-head">
                  <div className="a-sec-text">
                    <strong>{section.name}</strong>
                    <span>{(words[section.id] ?? "").trim() || "—"}</span>
                  </div>
                  <div className="a-sec-pic">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {picture ? <img src={picture} alt="" /> : <em>No picture</em>}
                  </div>
                </div>
                <div className="a-sec-products" aria-hidden="true">
                  <i /><i /><i /><i />
                </div>
              </div>
            );
          })}
        </div>
      </aside>

      {croppingFile && <ImageCropper file={croppingFile} aspect={SECTION_ASPECT} label="Choose the part of the picture to show (wide)" onConfirm={confirmCrop} onCancel={() => setCropping(null)} />}
    </div>
  );
}
