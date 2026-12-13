# Marketing site (`website/`, creedhandyman.com)

Moved out of CLAUDE.md to keep it short. Same text, same rules: read it before working in this area.

## Marketing site (`website/`)

A SEPARATE standalone Next.js app (static export) for Bernard's own
business site at **creedhandyman.com** — not part of the SaaS app build.
Excluded from the app's tsconfig; has its own package.json/node_modules.

- **Deploy: LIVE at https://www.creedhandyman.com** (apex 308s to www).
  Vercel project **`creed-website`** on the SAME repo, Root Directory =
  `website`, no env vars — every push to main deploys it alongside the
  app. DNS: the domain is registered at GoDaddy but its nameservers
  point at WIX, so records live in Wix's DNS manager (manage.wix.com →
  Domains): apex A → 216.150.1.1, www CNAME →
  b6e029a30a4a925d.vercel-dns-016.com. Old Wix records (if rollback is
  ever needed): apex A 185.230.63.107/.186/.171, www CNAME
  cdn3.wixdns.net. The `en` CNAME + MX records were left untouched.
  Gotcha fixed in f9a7cfb: website/ needs its OWN postcss.config.mjs —
  Next's config lookup walks up and finds the app's Tailwind config
  otherwise (works locally, breaks the Vercel build).
- **`website/src/lib/site.ts`** is the single source of truth for all
  business facts (phone, rate, hours, cities, services + per-service
  task lists, gallery, hero, lead endpoint). Edit there, updates
  everywhere.
- **Seasonal content** lives in `SEASON` in `website/src/lib/site.ts`
  (homepage band, city-page card, footer link, `/seasonal-home-maintenance`).
  Swap it each season per `website/SEASONAL.md`; the URL stays the same.
- **Quote form** (`/contact`) POSTs cross-origin to the app's public
  `/api/leads` (slug `creedhandyman`) — leads land in the app's Jobs as
  status "lead" + notify owners. CORS allowlist lives in
  `src/app/api/leads/route.ts` (prod site origins + localhost:3005).
- **Photos** in `website/public/assets` are real job photos pulled from
  the app's Supabase storage (resized). Swap freely; `Img.tsx` renders a
  placeholder if a path 404s.
- **Design**: dark industrial (Oswald + Source Sans 3, red #cd2425 /
  blue #005fb3), from the Claude-Design mockup. Tokens + all layout
  classes in `website/src/app/globals.css`. Gotcha: `.section`,
  `.hero-grid`, `.promo`, `.cta-close` share an element with
  `.container` — keep their padding top/bottom-only or the 24px side
  gutters vanish.
- **Dev**: `npm --prefix website run dev` → port 3005 (launch.json entry
  "website"). Type-check: `npx tsc --noEmit` inside `website/`.
- Pages: home, services (+6 slugs), gallery, pricing,
  property-managers, about, churches, contact, plus per-city SEO pages
  /handyman-{derby,haysville,goddard,bel-aire,kechi,andover,newton}-ks
  (shared CityPage template; Andover/Newton are outside Sedgwick County, so
  CITY_PAGES entries can carry their own `county` and areaLine names them), content in site.ts CITY_PAGES, linked from the footer city
  list + the homepage service-area chips, which mark linked towns with →).
  Write new town pages from REAL job history (query the Creed org's jobs by
  town name / ZIP in Supabase) — Bel Aire + Kechi were; Park City / Valley
  Center / Maize had ~no jobs (2026-10-08), so they were skipped as thin.
  Sitemap/robots/JSON-LD (HomeAndConstructionBusiness + per-service
  Service schema, service-area, no street address) + per-page
  canonicals done. The leftover Wix `en` CNAME was deleted 2026-09-25;
  Wix DNS now holds only the two Vercel records + MX.
