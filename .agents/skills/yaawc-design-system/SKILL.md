---
name: yaawc-design-system
description: 'Required for all UI component work: visual tokens, styling, and shared primitives; pair with yaawc-frontend-architecture for behavior.'
---

# YAAWC Design System

Tokens live in `src/app/globals.css` under `@theme` (Tailwind v4 CSS-first). **Anything that doesn't read from a token will not theme correctly.**

## Theming

A theme is **seven seeds** (`bg`, `fg`, `surface`, `accent`, `danger`, `success`, `warning`) + mode. `src/lib/theme/` owns it: `themes.ts` (built-in catalogue), `derive.ts` (pure colour maths — only the contrast-picked foregrounds are computed in TS), `apply.ts` (writes seeds onto `:root`; render-blocking boot script in `layout.tsx`). Everything else derives in `globals.css` via `color-mix` toward `var(--color-fg)`, so derivations are mode-agnostic and a theme switch needs no re-render.

- Built-ins are immutable; the one custom slot is written only by explicit, overwrite-confirmed copy/paste, and seed pickers are enabled only while it's active.
- A theme names a `syntax` style bound to both code renderers from one key (`syntax/` → Prism for fences; `codemirror.ts` derives the editor theme from the same style — kept out of `syntax/index.ts` so CodeMirror stays out of the chat bundle). Fences/editors paint the style's _own_ background, not `--color-surface`. Themes carry `family`/`variant` metadata: pickers show one tile per family per mode with a variant dropdown. Catppuccin (4 flavours × 14 accents) is generated from one shared table (`catppuccinPalette.ts`). Palette details: `docs/THEMES.md`.
- **Adding a token**: derive it with `color-mix` in `@theme`; only add a seed if it genuinely can't be derived (every seed is another picker + another value on every theme).
- **Reading the theme in a component**: `useActiveTheme()` — never read `document.documentElement` during render.
- Mode-specific CSS goes in the `[data-theme='light']` block, only for things that can't derive from a seed. `data-theme` is `light`/`dark` only.

## Tokens

- **Surface**: `bg-bg`, `bg-surface`, `bg-surface-2`, `bg-well`, `text-fg`, `text-fg-muted` (secondary/helper copy), `text-fg-subtle` (metadata/placeholders/counts), `border-surface-2` (alias `border-border`), `border-border-strong`, `bg-overlay`, `bg-overlay-strong`, `text-on-overlay` (constant light foreground for content over a scrim — the scrim tokens are black-based in both modes while `fg` inverts)
- **Brand**: `bg-accent`, `bg-accent-500/600/700`, `bg-accent-soft`, `text-accent`, `text-accent-fg`, `border-accent`, `border-accent-border`
- **Status**: `danger`/`success`/`warning`/`info` each as `bg-*`, `bg-*-soft`, `text-*`, `text-*-fg`, `border-*`; `bg-danger-700` for hover
- **Radius**: `rounded-control` (inputs/chips/small buttons) · `rounded-surface` (cards/panels) · `rounded-floating` (modals/popovers) · `rounded-pill`. Concentric: outer larger, inner smaller.
- **Shadow**: `shadow-resting/raised/floating` only — sparingly; this UI reads elevation from borders + surface contrast.
- **Motion**: color changes use `transition-colors duration-150`; explicit `duration-100` is reserved for intentionally fast compact-popover feedback. Name non-color transitions (`transition-opacity`, `transition-transform`, `transition-[opacity,transform]`, or `transition-[width]`) and declare their duration. Modal and switch transforms use `duration-200 ease-standard`. `Modal` and `PopoverPanel` animate enter-only via `starting:` and close instantly — never use headlessui's `Transition` or `transition` prop on them (closing mid-enter deadlocks into an invisible overlay, headlessui#3892). CSS props: `--duration-fast/base/slow`, `--ease-standard`. Extra classes: `animate-badge-pop` (one-shot spring entrance), `animate-indeterminate` (progress slide); `animate-spin` for spinners.
- **Typography**: body `text-sm` weight 400; `font-medium` emphasis; `font-semibold` headings (`text-lg/xl/2xl/3xl`); captions `text-xs`; compact counts and preset metadata `text-2xs`.
- **Spacing**: Tailwind 4px scale; half-steps (`gap-1.5`, `p-1.5`) are intentional for dense UI. Common: `py-2 px-3`, `gap-2`, `p-2`, `p-4` — match neighbors.

## Primitives (`src/components/ui/`) — use them, never hand-roll the role

Hand-rolling is what produced 46 button spellings, 21 card spellings, four list-row title sizes. If a needed semantic doesn't exist, extend the system (add a token to `@theme`) rather than reach for a raw value.

- **`Button`** — every labeled action button. `variant` (`primary` accent fill · `secondary` default · `ghost` · `danger` · `dangerSoft` · `successSoft`), `size` (`sm/md/lg`), `icon`, `loading` (spinner + disable + `aria-busy`). Owns the in-place 1px focus border, disabled, hover — `className` is layout only. Neutral variants focus with accent; filled variants focus with their contrast foreground. Link-as-button: `buttonClasses(variant, size)`. Out of scope: bare icon buttons, tab strips, chips.
- **`Card`** — every bordered content surface. Flat (no shadow); `radius` `surface` (default) or `floating` (outer wrapper). `className` for padding/layout only; optional `CardHeader/Title/Description/Content/Footer` slots.
- **`ApprovalPanel`** — shell for every in-message approval/prompt: header bar, `shadow-raised` floating card, capped scrolling body, `justify-end` footer. Props: `icon`, `title`, `chips`, `queuePosition/Total`, `onDismiss`, `footer`.
- **`Modal`** — the ONLY dialog shell; never hand-roll a `fixed inset-0` scrim or use headlessui `Dialog` directly. `size` `sm/md/lg/xl/full` (never pass a width class); `title` renders header + close; `headerAccessory` an optional node in the header row, right-aligned before the close button and never inside `DialogTitle`; `footer` holds the `Button`s (body `<form>` submits via `form={id}`); body scrolls at `p-5` (`bodyClassName` to override). Scrims outside Modal use `bg-overlay(-strong)`.
- **`PopoverPanel`** — every popover's panel, in place of headlessui's. Owns the enter fade; callers own positioning and surface classes.
- **`ImageLightbox`** — every full-screen image view. Callers own no viewer state: `useImageLightbox()` (provider mounted in `src/app/providers.tsx`) takes the slides to page, the starting index, and the trigger element to refocus. The component owns the zoom controls (percentage, `1:1`/`Fit`), caption, and counter, and themes itself only through the library's `--yarl__*` variables in `globals.css` — never `.yarl__*` class overrides. It is not a `Modal`: the library draws and stacks its own scrim, so it opens over a `Modal` without closing it, and that modal must ignore its own `onClose` while the viewer is open.
- **`Input` / `Textarea` / `Field` / `Select`** — every text form control and `<select>`. Shared `controlClasses`: `bg-well px-3 py-2 border border-surface-2 rounded-control text-sm …`. Focus is a **1px accent border flip in place** (`focus-border-neutral` + `transition-colors`) — no rings, nothing reflows. `Field` renders a wrapping `<label>` (implicit association); `hint`/`error` render outside the label, wired to `aria-describedby`/`aria-invalid` via `FieldContext` — don't also set `aria-label` when Field supplies the visible label. Textarea adds `resize-y`. Only raw inputs left: file/color/checkbox/radio; the chat composer reuses `controlClasses` on `react-textarea-autosize`. `className` for layout/density/deliberate overrides only.
- **`List`** (`ListRow`, `ListLoading`, `ListEmptyState`, `ListCount`) — every page-level browse list. `ListRow` slots: `leading`/`title`/`body`/`meta`/`actions`; `py-3`, `border-b border-surface-2`, title `text-base font-medium truncate`. **Navigation is a real `<a>`**: pass `href` (stretched link overlay) — never `router.push` on a `role="link"` div; nested clickables lift above via `listRowInteractive`. Chips are meta segments (`gap-x-3`, no interpuncts). Actions always visible (hover-reveal fails on touch), hover fill `bg-surface`. Destructive actions open a `Modal`, never inline Confirm/Cancel. Rows never stack responsively — meta wraps. `ListLoading`/`ListEmptyState` use explicit `compact`/`section`/`page` layouts and expose `data-list-state`/`data-list-layout`; preserve contextual copy and actions. e2e hooks: `data-list-row`, `data-list-row-title`.
- **`Tabs`** — every tab strip. `items: TabItem[]` (`key`, `label`, `icon?`, `href?` for link tabs — `replace?` avoids history stacking — or `onClick`) + `activeKey`; pass `aria-label`.
- **`IconButton`** — every standalone icon action or icon-only link. Requires `label` (used for the accessible name and tooltip), renders a 15px Lucide icon, and owns loading/disabled/`aria-busy` behavior. `tone` (`default` muted foreground · `danger` · `active` · `primary`). Primary and danger use their contrast foreground for focus; default and active use accent. Use `href` for icon links without replacing the link's navigation semantics.
- **`AppSwitch`** — every boolean toggle (headlessui `Switch` styled to tokens): `checked`, `onChange`, `disabled?`, `aria-label`. It keeps a reserved 1px border, uses accent focus while off and the checked contrast foreground while on, with 150ms track-color and 200ms `ease-standard` thumb motion.
- **`Badge`** — standard status and metadata pills: `tone` (`default` · `accent` · `danger` · `success` · `warning` · `info`), standard geometry `rounded-pill px-2 py-0.5 text-xs`, and `size="compact"` for count/preset metadata using `text-2xs`. Use it instead of hand-rolled status pills; keep one-off navigational chips and compact count containers caller-owned.
- **`SettingToggleRow`** — label + optional description + `AppSwitch` row. Owns `text-sm`/`text-xs text-fg-muted` typography, optional `nested` indentation, `mutedLabel`, and an optional icon tile. Use it for settings toggles; callers retain domain callbacks and may pass layout-only `className` for a surrounding surface.
- **Composer-local controls** — `ComposerActionButton` centralizes compact-square/content-width utility-trigger states and focus treatment; `ComposerPopover` centralizes composer floating-shell appearance. Popover callers retain Headless UI behavior, positioning, and nesting.
- **Focus** — controls reserve a 1px border and change only its color on `:focus-visible`: use `focus-border-neutral` for accent focus and `focus-border-contrast` for a control's current contrast foreground. Never use a 2px outline or offset for these primitives.
- **Spinners** — `<LoaderCircle className="animate-spin" />`, `text-accent` unless inside a colored fill. Sizes: 14 inline-icon · 16 small · 20 list/panel · 24 section · 32 full-page.

## Rules

Every color, radius, shadow, and spacing decision uses a semantic token, because anything else won't follow the active theme:

- Surface tokens for surfaces, `bg-accent`+`text-accent-fg` (hover `bg-accent-700`) for brand actions, `*-soft`/`text-*` status tokens for errors/success/warnings.
- No hex/`rgb()`/`oklch()` literals, raw Tailwind palette colors (`bg-red-500`, `text-gray-700`), or `text-white`/`bg-black`.
- Scrims use `bg-overlay`, not `bg-fg/*` (`fg` is light on dark themes).
- No arbitrary radii (`rounded-[10px]`) or new shadow utilities.
- Keep a visible focus indicator; bare `outline-none` removes it.
- Use only names defined in `globals.css` — not legacy aliases (`bg-light-primary`, `bg-dark-100`, …) or shadcn-style tokens (`bg-card`, `text-muted-foreground`, `bg-primary`, …), and don't invent new ones (`bg-surface-3`).

## Verifying

Themes can be light, dark, or fully custom (user-chosen bg + accent) — check legibility of any new surface/text combo across all three; non-token colors won't respond. The `ThemeController` overrides `--color-blue-*` with the user's accent, so `bg-blue-600` silently picks up the accent — don't rely on it.

Files of record: `src/app/globals.css` (tokens), `src/components/theme/Controller.tsx` (runtime theming), `src/components/ui/*` (primitives listed above).
