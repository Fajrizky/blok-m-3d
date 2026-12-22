# DESIGN.md: blok-m-3d

Direction for the 3D map of Kelurahan Melawai / Blok M. Read together with `ANALYSIS.md`
(engine notes) and the antislop audit trail in `anti-slop/`.

## Design Read

> Reading this as: a public 3D diorama of Kelurahan Melawai (Blok M, South Jakarta) for
> residents, visitors and map lovers, in a pencil-sketch-on-paper cartographic style
> inherited from Chartogne-Taillet, dial **ENERGY 3 / RHYTHM 2 / MOTION 3**.

## Dials

| Dial | Value | What it means here |
|---|---|---|
| **ENERGY** | 3 | The home screen is the product: a full-bleed hand-drawn 3D map with an age-gate style intro. The map is the loudest element on every screen; text and controls stay quiet around it. |
| **RHYTHM** | 2 | Two page families alternate: the live canvas (Home, Map) and editorial gabarit pages (History, Contact, Legal, place details) with consistent small-caps framing. Section order follows the story: heritage, market, street life, MRT. |
| **MOTION** | 3 | Choreographed pencil-sketch reveals, camera moves and ambient sound. Every long-running motion has an escape: pause/resume and sound toggle in the keyboard bar, native video controls, and `prefers-reduced-motion` handling. |

## Palette

| Role | Token | Reason |
|---|---|---|
| Paper base | `#fdfcf5`, `#fff5dd`, `#f9f6ee` | Warm paper ground; makes the pencil-built 3D world read as a drawn map, not a dashboard. |
| Ink | `#363832` (darker pencil), `#585858` (dark pencil), `#625e54`, `#464340` | Soft graphite hierarchy instead of pure black; all AA against paper. |
| Accent | `#c23d2a` | One vermilion accent for highlights, active language, place marks and focus rings. Contrast 5.11:1 on paper. |

Rules: 2 core families (paper, ink) plus 1 accent. No gradients, no glow, no glass,
no shadows. Colour never carries meaning alone: active language also has an underline,
focus has an outline, pressed buttons invert fill and text.

## Typography

| Use | Face | Reason |
|---|---|---|
| Display, place titles, captions | Shipley (Regular / Italic) | Owner-supplied reference from the Chartogne-Taillet site; a bookish engraving serif fits the drawn atlas. |
| Supporting labels | Sabon (Roman / Bold) | Same reference family; paired serif text face for longer reading. |

Uppercase with wide tracking is reserved for small captions, section labels and buttons
(`HISTORY`, `KONTAK`, `PETA`), never for long headings or body copy.

## Layout and composition

- **One focal point per screen**: the 3D map on Home, the giant place illustration on
  detail pages, the drawing on History.
- **Whitespace as structure**: gabarit pages use generous paper margins instead of cards
  and boxes; the only frames are thin pencil rules.
- **No template scaffolding**: no hero card grid, pricing, testimonials, FAQ, logo bar
  or four-column footer. Pages exist because the content needs them: map, places list,
  place detail, history, contact, legal notice, 404.
- **Control placement**: map and menu CTAs live in the top corners on content pages;
  the field navigator (1 to 14, two-line labels) sits on the bottom edge of the map.

## Identity motifs

- Pencil-sketch 3D render on paper with a vermilion accent, rebuilt per place illustration
  (shopping bag for Blok M Square, MRT/bus for the terminal, tree for the parks).
- Numbered field navigator and hand-drawn icons (bag, tree, train, building) that match
  the map, not a generic icon library.
- Editorial two-line place labels on the bottom strip.

## Motion

- Intro: letter-by-letter reveal of the welcome line, sketched map drawing in progress,
  then the free camera mode.
- Hovering the field strip highlights a field; clicking focuses it.
- Motion longer than 5 seconds always has a control: pause/resume for the 3D timeline and
  sound toggle in the keyboard bar (`.a11y-bar`), native controls on the History video.
- `prefers-reduced-motion: reduce`: CSS transitions collapse, the History video stops
  autoplaying and looping, the 3D timeline pauses once free mode is reached, ambient
  sound is muted. Everything can be resumed on demand.

## Accessibility rules baked into the design

- Visible `:focus-visible` ring: 2px `#c23d2a`, offset 3px. Never removed without a
  replacement.
- Mobile tap targets at least 44x44px for links and buttons.
- One `<main>`, one `<header>`, one `<nav>` (menu overlay + keyboard bar), one `<footer>`
  and a single `<h1>` per page.
- Keyboard bar (`.a11y-bar`) exposes: open menu, sound toggle, pause/resume animation,
  and links to Map, Places, History, Contact, Legal. It appears on keyboard focus.
- Canvas carries `role="img"` with a localized label plus fallback text; menu items are
  real links with `href`; controls are `<button>` elements.
- When WebGL is unavailable or the 3D bundle fails to load, an error panel offers links
  to the content pages and a reload button.

## Written reasons (R-31)

- **Colour**: paper and graphite from the owner's reference; vermilion as the only accent
  so highlights and the active language read at a glance.
- **Layout**: full-bleed map for immersion; editorial long-scroll pages so text stays
  readable without touching the 3D scene.
- **Typography**: Shipley and Sabon from the reference; small-caps tracking for cartouche
  labels only.
- **Spacing**: generous margins reproduce the printed-atlas feel; strip navigator stays
  compact at the bottom edge to keep the map tall.
- **No cards**: content is narrative and places, not feature marketing; lists and tables
  carry the structured data (landmarks table, legal sections).
- **Illustration**: each place illustration is drawn in the same pencil and vermilion
  language as the map so the rebuilt world feels like one atlas.

## Owner-approved overrides

- **R-30 (clone of an existing brand)**: the owner explicitly asked for a 1:1 rebuild
  using the Chartogne-Taillet palette and visual language; kept deliberately.
- **R-21 (fixed light theme, no dark toggle)**: the paper theme is the identity of the
  reference; kept deliberately. A dark mode would be a separate design decision.
