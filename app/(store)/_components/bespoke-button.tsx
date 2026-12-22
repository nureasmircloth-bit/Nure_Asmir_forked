/**
 * The "Bespoke" call to action: a black button with a thin gold edge that opens a WhatsApp chat with the shop's own number and a ready message.
 * `href` comes from whatsappMessageLink(), so the number is the one the owner keeps in Settings. A plain link, so it works on the server-built home page too.
 */
export function BespokeButton({
  href,
  title = "Design your bespoke",
  note = "Chat with us on WhatsApp",
  tone = "dark",
  onClick,
}: {
  href: string;
  title?: string;
  note?: string;
  tone?: "dark" | "light";
  onClick?: () => void;
}) {
  return (
    <a className={`bespoke-button bespoke-${tone}`} href={href} target="_blank" rel="noopener noreferrer" onClick={onClick}>
      <span className="bespoke-mark" aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
          <path d="M12.04 2a9.93 9.93 0 0 0-8.5 15.05L2 22l5.1-1.5A9.96 9.96 0 1 0 12.04 2Zm0 18.1a8.1 8.1 0 0 1-4.13-1.13l-.3-.18-3.03.9.92-2.95-.2-.31a8.1 8.1 0 1 1 6.74 3.67Zm4.44-6.07c-.24-.12-1.44-.71-1.66-.79-.22-.08-.39-.12-.55.12-.16.24-.63.79-.77.95-.14.16-.28.18-.52.06-.24-.12-1.02-.38-1.94-1.2-.72-.64-1.2-1.43-1.34-1.67-.14-.24-.02-.37.1-.49.11-.11.24-.28.36-.42.12-.14.16-.24.24-.4.08-.16.04-.3-.02-.42-.06-.12-.55-1.32-.75-1.81-.2-.47-.4-.41-.55-.42h-.47c-.16 0-.42.06-.64.3-.22.24-.84.82-.84 2s.86 2.32.98 2.48c.12.16 1.69 2.58 4.1 3.62.57.25 1.02.4 1.37.5.58.18 1.1.16 1.51.1.46-.07 1.44-.59 1.64-1.16.2-.57.2-1.06.14-1.16-.06-.1-.22-.16-.46-.28Z" />
        </svg>
      </span>
      <span className="bespoke-text">
        <strong>{title}</strong>
        <small>{note}</small>
      </span>
    </a>
  );
}
