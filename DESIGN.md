# Nomon Design System

The Nomon Design System defines the shared visual language, motion principles, and UI conventions across all GNOME Shell extensions in this repository. It is derived from **Nomon Island** and serves as the single source of truth for any extension that renders Shell UI (`St`/`Clutter`) or Preferences UI (`GTK 4`/`Libadwaita`).

> **Note on GNOME Shell `St` CSS:** GNOME Shell's `St` stylesheet engine does not support standard CSS custom properties (`var(--token)`). Use the concrete values documented here inside each extension's `stylesheet.css`, and import matching JS constants from `./lib/shared/designTokens.js` (`shared/designTokens.js`) whenever runtime style or motion values are computed in JavaScript.

---

## 1. Visual Principles

1. **Obsidian Minimalism**: Deep near-black surfaces (`#0a0a0c`), subtle translucent inner cards, and crisp `1px` hairlines — never heavy drop shadows, muddy grays, or decorative gradients.
2. **High-Contrast Monochrome Active States**: Active pills, selected toggles, and primary highlights invert cleanly to pure white (`#ffffff`) with obsidian foreground (`#0a0a0c`). Reserve color strictly for semantic meaning (focus, recording, warnings).
3. **Calm Density**: Keep header rows uncluttered (at most 4 icon actions). Group secondary or companion controls into clean, labeled pill bars or cards rather than crowding rows with unlabeled icons.
4. **Zero Struts, Zero Intrusion**: Floating overlays never reserve workspace struts (`affectsStruts: false`) and never obscure fullscreen content unintentionally.

---

## 2. Color Palette

### Surfaces & Borders

| Token | Value | Usage |
|---|---|---|
| `surfaceBase` | `#0a0a0c` | Primary shell container background (pills, HUDs, OSDs, popups) |
| `surfaceMenu` | `rgba(11, 11, 13, 0.97)` | Anchored GNOME Shell menus (Quick Settings, Calendar) |
| `surfaceCard` | `rgba(255, 255, 255, 0.06)` | Elevated inner card / grouped section container |
| `surfaceControl` | `rgba(255, 255, 255, 0.09)` | Resting interactive button / chip background |
| `surfaceControlHover` | `rgba(255, 255, 255, 0.18)` | Hovered interactive button / chip background |
| `surfaceControlPress` | `rgba(255, 255, 255, 0.26)` | Pressed interactive button / chip background |
| `surfaceDisabled` | `rgba(255, 255, 255, 0.04)` | Unavailable or disabled interactive control |
| `borderSubtle` | `rgba(255, 255, 255, 0.05)` | Compact outer container hairline |
| `borderCard` | `rgba(255, 255, 255, 0.07)` | Inner card hairline (`1px solid`) |
| `borderExpanded` | `rgba(255, 255, 255, 0.08)` | Expanded container / micro-capsule hairline |

### Foreground / Ink Hierarchy

| Token | Value | Usage |
|---|---|---|
| `inkHighlight` | `#ffffff` | Primary icons, active indicators, pure white accents |
| `inkPrimary` | `#f5f5f7` | Default body text, headings, standard icons |
| `inkSecondary` | `rgba(245, 245, 247, 0.84)` | Secondary labels, percentages, subtle metadata |
| `inkMuted` | `rgba(245, 245, 247, 0.56)` | Empty states, timestamps, helper text |
| `inkDisabled` | `rgba(245, 245, 247, 0.34)` | Disabled controls and inactive indicator dots |
| `inkOnActive` | `#0a0a0c` | Text and icons placed on `#ffffff` active surfaces |

### Active, Focus & Semantic Accents

| Token | Value | Usage |
|---|---|---|
| `activeBg` | `#ffffff` | Selected toggle, active workspace pill, active mode chip |
| `activeBgHover` | `rgba(255, 255, 255, 0.90)` | Hover state for an active `#ffffff` control |
| `focusAccent` | `#78aeed` | Keyboard focus ring (`inset 0 0 0 2px rgba(120, 174, 237, 0.95)`) and active slider focus |
| `semanticDanger` | `#ff453a` | Active screen recording dot, destructive indicators |
| `semanticWarning` | `#ff9f0a` | Low-battery or caution states |
| `semanticNotice` | `#ffd60a` | Subtle attention dot (e.g. unread status) |

---

## 3. Geometry, Radii & Spacing

### Border Radii

| Token | Value | Usage |
|---|---|---|
| `radiusExpanded` | `24px` | Expanded floating containers and main cards |
| `radiusCompact` | `16px` | Compact idle capsules and compact overlays |
| `radiusCard` | `14px` | Inner grouped cards inside an expanded container |
| `radiusChip` | `10px` | Labeled toggle chips and action tiles (`10px`–`12px`) |
| `radiusPill` | `999px` | Circular icon buttons, status dots, full pills |

### Spacing & Sizing

- **Section vertical spacing**: `10px` between stacked cards inside an expanded container.
- **Split-row horizontal spacing**: `8px` between equal-width side-by-side cards.
- **Inner card padding**: `4px` to `8px` (`padding: 4px; spacing: 6px;` for compact chip bars).
- **Circular header action buttons**: `min-width: 28px; min-height: 28px; padding: 7px; border-radius: 999px;`.

---

## 4. Typography & Iconography

- **Font sizes**:
  - `10pt` (`font-weight: 600`): Card/header titles.
  - `8.5pt` (`font-weight: 600`): Standard chip labels, status badges, compact readouts.
  - `8pt`: Secondary metadata and compact captions.
- **Icons**:
  - Always use standard GNOME `-symbolic` icons that exist in both Adwaita and Yaru themes.
  - Standard control icons: `13px`–`15px` (`icon-size: 13px` in chip bars, `14px` in mini quick actions, `15px` in sliders).
  - Feature / empty-state icons: `20px`.

---

## 5. Motion & Animation Rules

1. **Snappy, Not Slow**:
   - CSS state transitions (hover, press, color): `120ms`–`140ms`.
   - Window / panel / layout transitions: `180ms`–`220ms` with `Clutter.AnimationMode.EASE_OUT_EXPO` (or critically damped spring motion).
2. **GPU-Composited Only**:
   - Animate **only** `translation_x`, `translation_y`, `scale_x`, `scale_y`, and `opacity`.
   - **Never** call `.ease()` with `x`, `y`, `width`, or `height` (enforced by `make check`). Use FLIP transforms (`move_resize_frame` once + inverse GPU transform ease to identity).
3. **Accessibility & Teardown**:
   - Always check `St.Settings.get().enable_animations` before starting animations.
   - Always cancel in-flight transitions and reset transforms to identity (`translation: 0`, `scale: 1`) on `disable()`.

---

## 6. Preferences UI (`prefs.js`) Conventions

All extension preference windows use native **GTK 4 + Libadwaita (`Adw`)**:

- Root structure: `Adw.PreferencesPage` → grouped `Adw.PreferencesGroup` sections (e.g., *Behavior*, *Gaps / Layout*, *Shortcuts*, *Reset*).
- Controls: `Adw.SwitchRow`, `Adw.SpinRow`, `Adw.ComboRow`, and `Adw.ActionRow` with clear English titles and concise one-sentence subtitles.
- Bind dependent rows via `settings.bind(..., 'sensitive', Gio.SettingsBindFlags.GET)` so inactive sub-options dim automatically.
- Destructive *Reset to Defaults* actions must confirm via `Adw.AlertDialog` and display an `Adw.Toast` on completion.
- Disconnect all `settings.connect(...)` signal IDs on `window.connect('destroy', ...)`.

---

## 7. CSS & Conflict-Free Rules

- Every CSS class in `extensions/<slug>/stylesheet.css` **must** be prefixed with `.nomon-<slug>-`.
- Never style unscoped GNOME Shell classes globally without a `.nomon-<slug>-` scope class.
- Never hardcode third-party OS/DE brand names in code, UI strings, schemas, or documentation — keep all terminology native to **Nomon**.
