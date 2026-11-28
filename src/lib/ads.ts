/**
 * Reserved ad places. Both stay off until a network is connected, so the
 * layout collapses instead of showing an empty box.
 *
 * To turn a place on later, set `enabled` and mount the network tag inside
 * the matching `AdSlot`. The rail is desktop-only; phones only use the band
 * between the summary and the transcript.
 */
export const adSlots = {
  rail: { enabled: false, elementId: "ad-rail" },
  band: { enabled: false, elementId: "ad-band" },
} as const;

export type AdPlace = keyof typeof adSlots;
