# ReelFind Design System

Authoritative design specification for the **ReelFind** visual system (`src/styles/ui-theme.css`, `src/styles/globals.css`, `tailwind.config.ts`, and `src/components/ui/*`).

---

## 1. Design Philosophy

ReelFind is a lightweight editorial cinema interface built for rapid scanning, effortless browsing, and uninterrupted playback across Desktop, Mobile, and 10-Foot TV displays. Its principles synthesize **Don Norman's _The Design of Everyday Things_** and **Steve Krug's _Don't Make Me Think_**:

- **Clear Affordances & Signifiers**: Interactive elements (buttons, tabs, chips, links) look unmistakably clickable via consistent borders, hover/active states, and control heights. Read-only tags and metadata must never wear button chrome.
- **Immediate Feedback**: Every hover, focus, active selection, loading transition, and destructive action communicates state immediately—using semantic accents for selection, soft fills for hover, and critical tones for irreversible operations.
- **Constraints & Safety**: Single primary CTA per section/dialog prevents decision paralysis; destructive actions require distinct visual separation (`--ui-critical`) and inline confirmation; form controls enforce clear focus rings and safe touch/TV hit targets.
- **Scannability**: Poster-first visual hierarchy, predictable card anatomy, `tabular-nums` on ratings/durations/counts, and consistent horizontal/vertical rhythm let users scan titles without reading noise.
- **Orientation ("You Are Here")**: Active routes are visibly anchored in Desktop Sidebar, Mobile Bottom Navigation (accent tint + bold text), and TV Navigation Bar, with clear page headers separating context from content.

---

## 2. Color Palette & Semantic Tokens

All color tokens in `src/styles/ui-theme.css` are stored as **RGB triplets** (`R G B`) so they compose cleanly with alpha opacity (`rgb(var(--ui-token) / <alpha>)`) and Tailwind `ui.*` utilities (`bg-ui-surface`, `text-ui-accent`, `border-ui-border`, etc.).

### Theme Modes: Dark Ink & Warm Amber vs. Light Warm Paper

| Semantic Token        | Tailwind Alias     | Dark Mode (`:root`)       | Light Mode (`:root.light`) | Role                                           |
| --------------------- | ------------------ | ------------------------- | -------------------------- | ---------------------------------------------- |
| `--ui-bg`             | `ui.bg`            | `10 11 14` (`#0A0B0E`)    | `247 246 242` (`#F7F6F2`)  | App canvas background                          |
| `--ui-surface`        | `ui.surface`       | `19 21 27` (`#13151B`)    | `255 255 255` (`#FFFFFF`)  | Primary card / panel surface                   |
| `--ui-surface-strong` | `ui.surfaceStrong` | `26 29 38` (`#1A1D26`)    | `242 240 235` (`#F2F0EB`)  | Elevated / hover / recessed fills              |
| `--ui-border`         | `ui.border`        | `35 39 48` (`#232730`)    | `224 219 210` (`#E0DBD2`)  | Structural hairline border                     |
| `--ui-text`           | `ui.text`          | `244 242 237` (`#F4F2ED`) | `20 22 26` (`#14161A`)     | Primary readable copy                          |
| `--ui-text-muted`     | `ui.muted`         | `143 150 163` (`#8F96A3`) | `93 100 112` (`#5D6470`)   | Secondary metadata & labels                    |
| `--ui-accent`         | `ui.accent`        | `229 169 60` (`#E5A93C`)  | `180 83 9` (`#B45309`)     | Brand amber highlight, active tabs/badges      |
| `--ui-accent-warm`    | `ui.accentWarm`    | `238 184 84` (`#EEB854`)  | `217 119 6` (`#D97706`)    | Warm highlight on dark hero/media scrims       |
| `--ui-cta`            | `ui.cta`           | `229 169 60` (`#E5A93C`)  | `20 22 26` (`#14161A`)     | Primary CTA fill (Amber in Dark, Ink in Light) |
| `--ui-on-cta`         | `ui.onCta`         | `10 11 14` (`#0A0B0E`)    | `255 255 255` (`#FFFFFF`)  | Text/icon on primary CTA                       |
| `--ui-on-accent`      | `ui.onAccent`      | `10 11 14` (`#0A0B0E`)    | `255 255 255` (`#FFFFFF`)  | Text/icon/checkmark on `--ui-accent` fills     |
| `--ui-success`        | `ui.success`       | `95 214 160` (`#5FD6A0`)  | `23 108 69` (`#176C45`)    | Positive/complete status                       |
| `--ui-critical`       | `ui.critical`      | `255 139 145` (`#FF8B91`) | `164 35 55` (`#A42337`)    | Destructive actions & errors                   |
| `--ui-focus`          | `ui.focus`         | `229 169 60` (`#E5A93C`)  | `20 22 26` (`#14161A`)     | Keyboard & TV focus ring color                 |

### Media Overlay & Scrim Tokens

Always use fixed dark media scrim tokens over posters, backdrops, and video players so overlays remain legible in both Dark and Light themes:

- `--ui-media-scrim: rgb(10 11 14 / 0.78)`
- `--ui-media-border: rgb(255 255 255 / 0.16)`

---

## 3. Spacing, Margin & Padding Scale

All layout spacing snaps to a **4px base grid**:

| Token           | Value  | Primary Usage                                                              |
| --------------- | ------ | -------------------------------------------------------------------------- |
| `--ui-space-1`  | `4px`  | Tight icon/label gap, sidebar nav item gap, segmented control tray padding |
| `--ui-space-2`  | `8px`  | Chip/button gaps, compact padding, action link horizontal padding          |
| `--ui-space-3`  | `12px` | Default internal row gap, poster-to-footer gap, nav section dividers       |
| `--ui-space-4`  | `16px` | Mobile page gutter, card padding, form field spacing, grid mobile gap      |
| `--ui-space-5`  | `20px` | Medium panel padding, desktop history row padding                          |
| `--ui-space-6`  | `24px` | Page section spacing, desktop search card padding, desktop grid column gap |
| `--ui-space-8`  | `32px` | Desktop page gutter, home content section gap, desktop grid row gap        |
| `--ui-space-12` | `48px` | Empty-state vertical padding, TV vertical container padding                |
| `--ui-space-16` | `64px` | TV horizontal container gutter                                             |

### Container Gutters (`--ui-gutter-x`)

- **Mobile (`< 768px`)**: `16px`
- **Desktop (`>= 768px`)**: `32px` (max content width `1600px`)
- **TV Browse (`[data-tv-browse='true']`)**: `64px` (max content width `1920px`)

### Section Rhythm & Card Anatomy

- **Page Headers** (`.ui-library-header`, `.ui-search-header`): `padding-block: 8px 24px` with a `1px solid var(--ui-border-default)` bottom rule.
- **Poster Cards** (`.ui-video-card-poster`): Bordered `2:3` poster container (`--ui-radius-md`) + unbordered footer below (`margin-top: 12px; padding: 0;`), aligned identically with `SkeletonPosterCard` (`mt-3 px-0`).
- **Resume / Continue-Watching Cards** (`.ui-resume-card`): Full-bleed landscape cover inside a single bordered card (`--ui-radius-md`) with `12px 16px` footer padding and inline bottom progress bar.
- **Search Result Cards** (`.ui-search-card`): `104px` poster + `16px` padding/gap on mobile; `128px` poster + `24px` padding/gap on `>= 640px`; `160px` poster + `24px` padding / `32px` gap in TV mode.

---

## 4. Borders, Dividers, Surfaces & Radii Hierarchy

### Semantic Border Tokens

| Token                 | Value                           | Usage                                                            |
| --------------------- | ------------------------------- | ---------------------------------------------------------------- |
| `--ui-border-subtle`  | `rgb(var(--ui-border) / 0.65)`  | Row dividers inside lists, settings groups, and tables           |
| `--ui-border-default` | `rgb(var(--ui-border))`         | Cards, inputs, headers, sidebar rails, panels                    |
| `--ui-border-hover`   | `rgb(var(--ui-text) / 0.28)`    | Subtle interactive hover border elevation                        |
| `--ui-border-accent`  | `rgb(var(--ui-accent) / 0.45)`  | Active/selected controls (`[data-active='true']`, focused cards) |
| `--ui-border-danger`  | `rgb(var(--ui-critical) / 0.4)` | Destructive buttons, error alerts, confirm bars                  |
| `--ui-border-success` | `rgb(var(--ui-success) / 0.4)`  | Success banners & completed states                               |
| `--ui-border-on-dark` | `rgb(255 255 255 / 0.16)`       | Hairlines inside dark hero/media overlays                        |

### Surface Tiers (`src/components/ui/Surface.tsx`)

| Variant   | Class              | Visual Treatment                                                                                                    | Use Case                                                       |
| --------- | ------------------ | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `plain`   | `.ui-glass-subtle` | `bg: --ui-surface`, borderless by default                                                                           | Subtle recessed trays or sections that supply their own border |
| `raised`  | `.ui-glass`        | `bg: --ui-surface`, `1px solid --ui-border-default`, `--ui-shadow-soft`                                             | Standalone cards, forms, banners, panels (crisp in Light mode) |
| `frosted` | `.ui-glass-strong` | `bg: rgb(var(--ui-bg) / 0.9)`, `backdrop-filter: blur(12px)`, `1px solid --ui-border-default`, `--ui-shadow-strong` | Floating overlays, popovers, sticky/translucent headers        |

### Border Radii

| Token            | Tailwind Class  | Value  | Usage                                                                     |
| ---------------- | --------------- | ------ | ------------------------------------------------------------------------- |
| `--ui-radius-xs` | `rounded-ui-xs` | `6px`  | Action links, segmented tabs, chips/pills inside trays, mini icon buttons |
| `--ui-radius-sm` | `rounded-ui-sm` | `8px`  | Buttons, inputs, nav items, filter pills, compact dropdowns               |
| `--ui-radius-md` | `rounded-ui-md` | `12px` | Cards, poster frames, panels, dialogs                                     |
| `--ui-radius-lg` | `rounded-ui-lg` | `16px` | Hero stage, auth split layout, large featured cards                       |

### Motion Tokens

- `--ui-motion-fast: 120ms` (`duration-motionFast`) — micro hover/color shifts
- `--ui-motion-base: 180ms` (`duration-motionBase`) — tab/view swaps, card lift
- `--ui-motion-slow: 220ms` (`duration-motionSlow`) — poster scale, slide entrances
- All transitions honor `@media (prefers-reduced-motion: reduce)`.

---

## 5. Control Heights, Touch Targets & 10-Foot TV Mode Contracts

| Token             | Value  | Context                                                                                         |
| ----------------- | ------ | ----------------------------------------------------------------------------------------------- |
| `--ui-ctrl-sm`    | `32px` | Compact desktop controls (segmented tabs, topbar submit, action links)                          |
| `--ui-ctrl-md`    | `36px` | Standard desktop buttons, toolbar icon buttons, compact admin controls                          |
| `--ui-ctrl-touch` | `44px` | Minimum interactive target on mobile (`@media (max-width: 767px)`)                              |
| `--ui-ctrl-tv`    | `64px` | Minimum interactive target in 10-Foot TV mode (`data-tv-mode='true'` / `data-tv-browse='true'`) |

### Focus & TV Contracts

- **Web/Desktop Focus**: Global `:focus-visible` uses `2px solid rgb(var(--ui-focus) / 0.55)` (`outline-offset: 2px`) so mouse clicks never flash focus rings while keyboard navigation stays unmistakable.
- **TV Focus (`[data-tv-mode='true']`)**: Preserves explicit `:focus` outlines (`3px` general controls, `4px` ArtPlayer controls and viewport) because D-pad navigation relies on programmatic `.focus()`.
- **TV Blocking Overlays & Startup**: Buttons inside `[data-tv-player-blocking-overlay='true']` and `.ui-startup-budget` scale to `min-height: 64px; font-size: 22px;` in TV mode.
- **History Row Contract**: `.ui-history-row` remains a horizontal flex row (never `grid-template-columns`, never `position: absolute`) so TV remote focus and delete actions stay predictable.

---

## 6. Z-Index & Layering Scale

| Token            | Value | Layer                                                                     |
| ---------------- | ----- | ------------------------------------------------------------------------- |
| `--ui-z-overlay` | `20`  | Card badges, `ScrollableRow` edge fade & scroll buttons (`z-20`)          |
| `--ui-z-sidebar` | `40`  | Fixed desktop navigation rail (`.ui-sidebar`), popovers (`z-40`)          |
| —                | `45`  | In-player floating toast notifications (`z-[45]`)                         |
| `--ui-z-topbar`  | `50`  | Sticky top search & navigation bar (`z-50`)                               |
| `--ui-z-nav`     | `50`  | Navigation chrome baseline (mobile bottom nav remains above page content) |

---

## 7. Shared UI Primitives

All primitives in `src/components/ui/*` use `tailwind-merge` (`twMerge`) so caller `className` overrides resolve predictably without specificity fights:

- `Surface`: Polymorphic container supporting `plain | raised | frosted` variants and forwarding HTML/data attributes (e.g. `data-has-poster`).
- `ActionLink`: Unified link/button primitive for section actions (`查看更多`, etc.).
- `PosterGrid`: Responsive poster grid (`ui-poster-grid`).
- `PageHeader` & `SectionHeader`: Consistent heading hierarchy and action alignment.
- `LoadingPrimitives`: `SkeletonBlock`, `SkeletonText`, `SkeletonPosterCard`, `SkeletonResultCard`, and `LoadingRing` aligned to match loaded card dimensions.

---

## 8. Typography System (Option A2: Editorial Cinema)

ReelFind pairs a crisp, neutral neo-grotesque UI face (**IBM Plex Sans**) with an optical-size editorial serif (**Newsreader**) for cinema storytelling moments and a clean technical monospace (**JetBrains Mono**) for metadata, episode codes, and telemetry. All Latin / Latin-Ext variable WOFF2 fonts are **self-hosted** in `public/fonts/` and declared in `src/styles/fonts.css` with zero external CDN dependencies.

### Font Stacks & Tailwind Wiring

| CSS Variable     | Tailwind Utility | Self-Hosted Variable WOFF2 | Font Stack                                                                                                         | Role                                                        |
| ---------------- | ---------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| `--font-primary` | `font-primary`   | `IBM Plex Sans` (400–700)  | `'IBM Plex Sans', 'PingFang SC', 'Noto Sans SC', 'Microsoft YaHei', -apple-system, BlinkMacSystemFont, sans-serif` | UI copy, operational headings, navigation, controls, forms  |
| `--font-display` | `font-display`   | `Newsreader` (500–700)     | `'Newsreader', 'Noto Serif SC', 'Source Han Serif SC', 'Songti SC', 'STSong', Georgia, serif`                      | Editorial cinema moments: brand wordmark, hero, top-10 rank |
| `--font-mono`    | `font-mono`      | `JetBrains Mono` (400–600) | `'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace`                                                 | Kickers, episode badges, durations, debug & admin metrics   |

### Smart Serif Scoping & CJK Ergonomics

- **Intentional Editorial Serif (`--font-display`)**: Reserved strictly for `.ui-brand`, `.ui-home-feature-title`, `.ui-auth-story-title`, `.ui-top10-rank` (`lining-nums`), and `.ui-settings-avatar`.
- **Operational Page Headings (`--font-primary`)**: `.ui-library-header h1`, `.ui-search-header h1`, `.ui-player-header h1`, `.ui-play-loading-header h1`, and `.ui-auth-title` use `--font-primary` (`font-weight: 600; letter-spacing: -0.015em;`) so CJK ideographs and mixed Latin titles scan cleanly without tight serif collisions or loading-to-loaded layout shift (`24px` mobile, `30px` desktop).
- **Body Leading & Numerals**: `body` maintains a CJK-friendly `line-height: 1.6` across mobile and desktop breakpoints (`src/styles/globals.css`). Ratings, timestamps, episode counts, and tables always apply `font-variant-numeric: tabular-nums`.

### Desktop & Mobile Type Scale (8-Step)

| Token               | Size   | Typical Usage                                                                                                                                         |
| ------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--ui-text-micro`   | `12px` | Minimum readable floor: badges, kickers, sidebar counts, metadata, action links (only 4-col mobile bottom-nav labels may use `11px` for 360px phones) |
| `--ui-text-caption` | `13px` | Compact buttons, form labels, secondary descriptions, kind switches                                                                                   |
| `--ui-text-body`    | `14px` | Default UI body copy, nav items, card titles, form inputs                                                                                             |
| `--ui-text-card`    | `15px` | Emphasized card titles, account username                                                                                                              |
| `--ui-text-section` | `20px` | Section headings (`.ui-section-header h2`, player sidebar/detail headings), brand wordmark                                                            |
| `--ui-text-page`    | `24px` | Mobile operational page `h1`                                                                                                                          |
| `--ui-text-page-md` | `30px` | Desktop (`>= 768px`) operational page `h1` and auth panel heading                                                                                     |
| `--ui-text-hero`    | `30px` | Mobile hero feature title (`.ui-home-feature-title`)                                                                                                  |
| `--ui-text-hero-md` | `46px` | Desktop hero feature title (`.ui-home-feature-title`)                                                                                                 |

### 10-Foot TV Type Scale (5-Step)

In TV mode (`data-tv-browse='true'` / `data-tv-mode='true'`), **no text may drop below `18px`**:

| Token                  | Size   | Typical Usage                                                            |
| ---------------------- | ------ | ------------------------------------------------------------------------ |
| `--ui-tv-text-meta`    | `18px` | Minimum TV floor: kickers, badges, remaining-time overlays, timestamps   |
| `--ui-tv-text-body`    | `22px` | Descriptions, hints, player/filter controls, blocking overlay buttons    |
| `--ui-tv-text-control` | `26px` | Primary/secondary buttons, nav items, search/history titles, auth inputs |
| `--ui-tv-text-section` | `30px` | TV section headings (`.ui-section-header h2`, `.ui-player-sidebar h2`)   |
| `--ui-tv-text-page`    | `40px` | TV page `h1` headings and player error/loading headings                  |

---

## 9. Iconography System (Option B3: Standardized Lucide & Vector BrandMark)

ReelFind uses **Lucide (`lucide-react`)** as its single UI icon library, paired with a bespoke vector **`BrandMark`** (`src/components/ui/BrandMark.tsx`) and unified Lucide-geometry SVG controls inside ArtPlayer.

### Bespoke Vector Brand Mark

- **`BrandMark` (`src/components/ui/BrandMark.tsx`)**: Geometric cinema-frame / play-aperture SVG (`viewBox="0 0 24 24"`, `currentColor`, `aria-hidden="true"`) rendered inside `.ui-brand-mark` at `20px × 20px` across Desktop Top Bar, TV Header, and Auth Toolbar.
- **`public/logo.png`**: Preserved on disk for PWA manifest and `apple-touch-icon`.

### Canonical Semantic Icon Map

Every top-level domain concept owns a single unmistakable signifier (no icon collisions):

| Concept         | Canonical Icon | Rationale                                                            |
| --------------- | -------------- | -------------------------------------------------------------------- |
| 电视模式        | `Tv`           | Exclusively reserved for 10-Foot TV mode switching                   |
| 剧集            | `Clapperboard` | Replaces `Tv` in catalog navigation to eliminate TV-mode collision   |
| 综艺            | `Popcorn`      | Replaces opaque `Clover` with universally recognizable entertainment |
| AI 找片         | `Sparkles`     | Unified across top bar entry, search mode tabs, and `AiFindPanel`    |
| 豆瓣外链        | `ExternalLink` | Replaces chain `Link`; revealed on desktop hover/focus over posters  |
| 字段提示        | `CircleHelp`   | Replaces raw `?` text in admin `FieldTip` with focusable `<button>`  |
| 选集排序        | `ArrowUpDown`  | Replaces inline SVG in `EpisodeSelectorEpisodes`                     |
| 已看标记        | `Check`        | Replaces inline SVG checkmark in `EpisodeSelectorEpisodes`           |
| 展开 / 收起来源 | `ChevronDown`  | Rotates `180deg` when expanded on search result source toggles       |

### Optical Sizing, Stroke Weights & ArtPlayer Unification

- **CSS-Driven Sizing**: Icons size via Tailwind utilities (`h-3.5 w-3.5` = `14px`, `h-4 w-4` = `16px`, `h-5 w-5` = `20px`, `h-6 w-6` = `24px` in TV mode) rather than hardcoded `size={N}` props, with `aria-hidden="true"` on decorative glyphs.
- **Optical Stroke Scale**:
  - `strokeWidth={2}` for `14px` micro icons (badges, inline metadata)
  - `strokeWidth={1.75}` for `16–24px` standard UI chrome & navigation icons (`2.2` on active Mobile Bottom Nav tab for stronger "You Are Here" emphasis)
  - `strokeWidth={1.5}` for `32–40px` empty-state and hero warning icons
- **Play Icon Fill Convention**: Filled (`fill-current`) on primary/overlay play buttons; clean outline on secondary subtle buttons.
- **ArtPlayer Control Bar SVGs (`src/app/play/page.tsx` & `src/lib/cast.ts`)**: Custom ArtPlayer controls (`nextEpisode`, `CAST_ICON_SVG`) share exact geometry: `width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"`.
