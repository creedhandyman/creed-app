import type { Viewport } from "next";

/**
 * The app itself switches pinch-zoom off (app/layout.tsx) so it feels like an
 * app. A customer reading a quote must be able to zoom in, so the customer
 * pages (their layout.tsx) turn it back on.
 */
export const CUSTOMER_VIEWPORT: Viewport = { maximumScale: 5, userScalable: true };
