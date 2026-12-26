import { notFound } from "next/navigation";

export const metadata = { title: "Page not found", robots: { index: false } };

/** Any address that no other page answers. It exists only so that the shop's own "Page not found" (with the header, menu and search) is shown, instead of the bare one. */
export default function MissingPage() {
  notFound();
}
