import { adSlots, type AdPlace } from "@/lib/ads";

const placeClass: Record<AdPlace, string> = {
  rail: "ad-rail hidden lg:block",
  band: "ad-band",
};

export function AdSlot({ place }: { place: AdPlace }) {
  const slot = adSlots[place];
  if (!slot.enabled) return null;

  return (
    <aside data-ad-slot={place} aria-label="Advertisement" className={placeClass[place]}>
      <p className="text-xs text-muted">Ad</p>
      <div id={slot.elementId} />
    </aside>
  );
}
