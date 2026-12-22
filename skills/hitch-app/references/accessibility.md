# Widget accessibility: full audit

Load this when you build or review a widget's UI. The short rules are in `SKILL.md` ("Accessibility"); this is the full check against **WCAG 2.2 level AA**, adapted to a widget running in a sandboxed iframe inside a chat host.

The host owns the page around the card (its title, landmarks, chrome, and the iframe's own focus handling). The widget owns everything inside the iframe.

## How to audit

1. **Keyboard only.** Unplug the mouse: reach every control with Tab and Shift+Tab, use it with Enter or Space, close menus and dialogs with Escape. Repeat in every display mode the widget declares.
2. **Both themes.** Check contrast in light and dark, once with the host's variables and once with only your fallbacks (open the built widget in a plain browser tab).
3. **While it updates.** Let a poll repaint the card while a control has focus and while a screen reader is reading.
4. **Small and large.** Check at 320 CSS px wide (inline on a phone) and at 200% browser zoom.
5. **A screen reader.** VoiceOver (macOS, iOS) or NVDA (Windows). Automated scanners such as axe catch only a part of the problems; they never replace steps 1-4.

## Checklist (WCAG 2.2 AA)

### Perceivable

| Criterion | What it means in a widget |
|---|---|
| 1.1.1 Non-text content | Meaningful images and icons have a text alternative; decorative ones have `alt=""` or `aria-hidden="true"`. Icon-only buttons have an accessible name. |
| 1.3.1 Info and relationships | Headings, lists, tables and form labels use real elements (`<h2>`, `<ul>`, `<table>`, `<label for>`), not styled `<div>`s. |
| 1.4.1 Use of color | Status, errors and selection have a second cue: text, an icon or a pattern. |
| 1.4.3 Contrast (minimum) | Text: 4.5:1, or 3:1 from 24 px (or 18.66 px bold). In both themes, including the fallbacks. |
| 1.4.4 Resize text | Usable at 200% zoom with no lost content. |
| 1.4.10 Reflow | Works at 320 CSS px wide with no horizontal scrolling, except for content that needs it (wide tables, maps). |
| 1.4.11 Non-text contrast | Control borders, focus rings, chart lines and icons that carry meaning: 3:1 against what's next to them. |
| 1.4.12 Text spacing | Nothing clips when users increase line, letter or word spacing; avoid fixed heights on text containers. |
| 1.4.13 Content on hover or focus | Tooltips and popovers can be dismissed with Escape, can be hovered themselves, and stay until dismissed. |

### Operable

| Criterion | What it means in a widget |
|---|---|
| 2.1.1 Keyboard | Every action works from the keyboard. Prefer `<button>`, `<a href>`, `<input>`; a clickable `<div>` needs `role`, `tabindex="0"` and key handlers. |
| 2.1.2 No keyboard trap | Focus can always leave the widget, including in fullscreen and in any dialog it opens. |
| 2.2.2 Pause, stop, hide | Anything that moves, blinks or auto-scrolls for more than 5 seconds can be paused. Polling repaints don't count, as long as they don't animate. |
| 2.4.3 Focus order | Tab order follows the visual order. No positive `tabindex`. |
| 2.4.6 Headings and labels | Headings and labels say what the section or field is for. |
| 2.4.7 Focus visible | A visible focus indicator on every control; never `outline: none` without a replacement. |
| 2.4.11 Focus not obscured (minimum) | A focused control is never fully hidden, for example under the host's mobile header, under ChatGPT's floating composer in full screen (keep about 112 px clear at the bottom out of `inline`, as the templates do), or under a `position: fixed` bar. `useSafeArea()` padding prevents most cases. |
| 2.5.3 Label in name | A control's accessible name contains its visible label (the mode button labelled "Maximize" is named "Maximize", not "Toggle"). |
| 2.5.7 Dragging movements | Anything done by dragging (reorder, slider, map) also works with single clicks or taps. |
| 2.5.8 Target size (minimum) | Targets are at least 24 × 24 CSS px, or spaced so that a 24 px circle around each one doesn't overlap another. Aim for 44 × 44 on touch. |

### Understandable

| Criterion | What it means in a widget |
|---|---|
| 3.1.1 Language of page | `<html lang>` matches the host's locale (`useHostContext().locale`). |
| 3.2.1 On focus / 3.2.2 On input | Focusing or changing a field never submits, navigates or changes the display mode by itself. |
| 3.3.1 Error identification | Errors are described in text next to the field, not only shown with a red border. |
| 3.3.2 Labels or instructions | Every input has a visible label; formats are stated up front ("DD/MM/YYYY"). |
| 3.3.3 Error suggestion | Error text says how to fix it: "Enter a date after today", not "Invalid date". |

### Robust

| Criterion | What it means in a widget |
|---|---|
| 4.1.2 Name, role, value | Custom controls expose their role and state (`aria-expanded`, `aria-pressed`, `aria-selected`, `aria-checked`) and update it as it changes. |
| 4.1.3 Status messages | Results, saves and errors that appear without moving focus are announced through a live region (`role="status"`, or `role="alert"` for errors). |

## Patterns for MCP Apps widgets

**Theme-safe colors.** Take text and background from the same source. `color: var(--color-text-primary, #1a1a1a)` with `background: var(--color-background-primary, #fff)` keeps the host's pair, or your own pair, together. Mixing a host background with a hardcoded text color breaks contrast as soon as the host switches theme. Put your dark fallbacks in a `[data-theme="dark"]` block and check them too.

**Repaint without losing focus.** When a poll brings a new `version`, update the existing elements instead of replacing the tree: in React, give list items stable `key`s from the data, not array indexes. Never call `focus()` from a poll.

**Announce what matters, once.** Keep a single polite live region mounted from the start and write a short sentence to it only when something the user cares about changes ("Lesson 3 completed"), not on every poll:

```tsx
<div role="status" className="visually-hidden">{announcement}</div>
```

Hide it with this rule, never with `display: none` or `hidden`, which also hide it from screen readers:

```css
.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}
```

**Reduced motion.** Wrap transitions and animations in `@media (prefers-reduced-motion: no-preference)`, so they are off for users who ask for less motion.

**The display-mode button.** A real `<button>` whose visible text is the action ("Maximize", "Restore"), with the icon `aria-hidden="true"`. When the mode changes, the label changes and focus stays on the button.

**Dialogs inside the card.** Use `<dialog>` with `showModal()`: it makes the rest of the card inert while open, closes with Escape and returns focus to the control that opened it. Keeping focus inside an open modal is expected and is not a 2.1.2 trap, because Escape always closes it.
