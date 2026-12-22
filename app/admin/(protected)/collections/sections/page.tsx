import Link from "next/link";
import { HelpBox } from "../../../_ui/client";
import { PageHeader } from "../../../_ui/ui";
import { SectionsManager } from "./sections-manager";

export const dynamic = "force-dynamic";
export const metadata = { title: "Category page sections" };

export default function SectionsPage() {
  return (
    <>
      <PageHeader
        title="Category page sections"
        intro="Shape how a category page looks. Each category inside it becomes a section with a picture, a few words and its products. Scroll down the preview to see the page as shoppers do."
        actions={
          <Link className="a-btn a-btn-sm" href="/admin/collections">
            Back to categories
          </Link>
        }
      />
      <HelpBox id="category-sections">
        <ol>
          <li>Pick the main category, like “Shirts”. Its inner categories (Linen, Casual, Formal…) appear as sections.</li>
          <li>Press the arrows to move a section up or down. The preview on the right changes straight away.</li>
          <li>Press <strong>Choose picture</strong> to give a section its wide picture, then <strong>Save picture</strong>.</li>
          <li>Type a few words about the section and press <strong>Save words</strong>. A section with no products yet is not shown on the website.</li>
        </ol>
      </HelpBox>
      <SectionsManager />
    </>
  );
}
