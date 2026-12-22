import Image from "next/image";
import Link from "next/link";

/**
 * The picture-and-words block that opens each section of a category page ("Linen", "Casual", …): the name and a few words on the left,
 * a wide photo on the right (the photo comes first on a phone). The shop's products for that section sit right under it.
 */
export function CollectionSectionHead({
  name,
  description,
  imageUrl,
  blurDataUrl,
  href,
  priority = false,
}: {
  name: string;
  description?: string;
  imageUrl?: string;
  blurDataUrl?: string;
  href: string;
  priority?: boolean;
}) {
  return (
    <div className={`csec-head${imageUrl ? "" : " csec-head-plain"}`}>
      <div className="csec-text">
        <h2 className="csec-title">
          <Link href={href}>{name}</Link>
        </h2>
        {description && <p className="csec-desc">{description}</p>}
        <Link className="csec-link" href={href}>
          View all {name}
        </Link>
      </div>
      {imageUrl && (
        <Link className="csec-media" href={href} tabIndex={-1} aria-hidden="true">
          <Image
            src={imageUrl}
            alt={name}
            fill
            sizes="(max-width: 900px) 100vw, 62vw"
            priority={priority}
            {...(blurDataUrl ? { placeholder: "blur" as const, blurDataURL: blurDataUrl } : {})}
          />
        </Link>
      )}
    </div>
  );
}
