/**
 * The FOODSbyme logo: the app icon (the same image as the store and TikTok app
 * icon, and the favicon), then the wordmark: FOODS in black, byme lighter, and
 * the orange dot. Keep the icon: platform reviewers check that the site header
 * shows the same icon the app was submitted with.
 */
export default function Wordmark({ tone = 'light', className = '' }: { tone?: 'light' | 'dark'; className?: string }) {
  return (
    <span dir="ltr" className={`inline-flex items-center gap-2.5 ${className}`}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/app-icon-192.png"
        alt=""
        width={34}
        height={34}
        className={`h-[34px] w-[34px] rounded-[9px] ${tone === 'dark' ? 'ring-1 ring-cream/15' : ''}`}
      />
      <span
        className={`inline-flex items-baseline font-serif text-[22px] font-extrabold tracking-[-0.03em] ${
          tone === 'dark' ? 'text-cream' : 'text-ink'
        }`}
      >
        FOODS
        <span className={`font-normal ${tone === 'dark' ? 'text-cream/60' : 'text-muted'}`}>byme</span>
        <span aria-hidden className="ms-[3px] inline-block h-1.5 w-1.5 rounded-full bg-spice" />
      </span>
    </span>
  );
}
