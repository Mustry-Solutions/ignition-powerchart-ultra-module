---
title: "Themes and colours"
description: "The light and dark themes, and every colour as a CSS variable you can set from a view."
---

The chart and the Time Range component come in a light theme, the default, and a dark one:
set `theme` to `dark`. Every colour they use is a CSS variable (a custom property) named
`--pcu-...`, with a value for each theme: the toolbar, the side panel, menus, editors and the
time picker, and the chart itself (grid, axes, limits, alarms, notes, step lanes), which reads
the same variables. Set one on the component and it wins over the theme's value, in either
theme, on the chart too.

**Following the session's theme.** Perspective's theme is a session prop, so bind `theme` to an
expression, for example for Perspective's `dark`, `dark-cool` and `dark-warm`:

```
if(indexOf({session.props.theme}, "dark") >= 0, "dark", "light")
```

**Changing a colour.** In the component's `style` (the Designer's property editor, or the view's
JSON), add the variable as a key:

```json
"style": { "--pcu-surface": "#101418", "--pcu-grid": "#26303a", "--pcu-accent": "#00a050" }
```

For every chart in a project, put a rule in the project's Advanced Stylesheet or a Perspective
theme file. It must be on `.pcu` (both themes), `.pcu--dark` (the dark theme only) or
`.pcu:not(.pcu--dark)` (the light theme only). A value on `:root`, where Perspective's theme
files declare their own variables, does not reach the chart: the component sets its defaults on
`.pcu`, and those win over anything it would inherit.

```css
.pcu { --pcu-accent: #00a050; }
.pcu:not(.pcu--dark) { --pcu-limit-hi: #b8860b; }
.pcu--dark { --pcu-surface: #0d1117; --pcu-raised: #161b22; }
```

The defaults count for nothing in CSS (they sit in `:where()`), so any of these rules wins over
them, whatever the order of the stylesheets. Between rules of your own the usual CSS order
applies. A change applies at once, the chart's colours included, also when a stylesheet loads
later (a theme switched in the session).

**The main colours.** Most changes need only these. The hover, soft, line, ink and faint shades
of the accent, critical and warning colours follow them (below). On a light accent, such as a
yellow, set `--pcu-on-fill` to a dark colour as well, for the text on it.

| Variable | Colours | Light | Dark |
|---|---|---|---|
| `--pcu-surface` | The component's and the plot's background | `#fcfcfb` | `#1a1a19` |
| `--pcu-raised` | Buttons, fields, menus, side panel, editors, dialogs, the time picker; the ground of labels and x-trace boxes on the chart | `#ffffff` | `#232322` |
| `--pcu-line` | Borders | `#e0dfd9` | `#3b3a37` |
| `--pcu-grid` | The chart's grid lines | `#e6e5e0` | `#2e2e2b` |
| `--pcu-ink` | Text | `#0b0b0b` | `#ececea` |
| `--pcu-ink-2` | Secondary text, axis labels and units, a note's line without a colour | `#52514e` | `#a6a59f` |
| `--pcu-accent` | Primary buttons, focus rings, the selected tab, ticked tags, the box zoom | `#2a78d6` | `#2a78d6` |
| `--pcu-on-fill` | Text on the accent, on Delete and on a state's colour in a step lane | `#ffffff` | `#ffffff` |
| `--pcu-critical` | Bad quality, critical alarms, Delete, invalid fields | `#d03b3b` | `#c93c36` |
| `--pcu-warning` | Medium priority alarms, the band beyond Hi and Lo | `#fab219` | `#fbb315` |

**Fine-tuning: the derived shades.** Each is mixed from its colour by default, so it follows a
value you set for that colour (on the same element: the component's style or the same rule). Set
one only to tune it. "accent 89% + black" means `color-mix(in srgb, var(--pcu-accent) 89%,
black)`; "+ raised" and "+ ink" mix with `--pcu-raised` and `--pcu-ink`.

| Variable | Colours | Light | Dark |
|---|---|---|---|
| `--pcu-accent-hover` | A primary button under the pointer | accent 89% + black | accent 89% + black |
| `--pcu-accent-soft` | A pressed button's ground, chips, the range in the calendar | accent 12% + raised | accent 25% + raised |
| `--pcu-accent-line` | A pressed button's border | accent 55% + raised | accent 65% + raised |
| `--pcu-accent-ink` | A pressed button's text, links | accent 68% + black | accent 35% + ink |
| `--pcu-accent-faint` | Selected rows, the pen being edited, info notices | accent 8% + raised | accent 14% + raised |
| `--pcu-critical-hover` | Delete under the pointer | critical 87% + black | critical 87% + black |
| `--pcu-critical-soft` | Error notices, invalid fields | critical 10% + raised | critical 16% + raised |
| `--pcu-critical-line` | Their borders | critical 30% + raised | critical 50% + raised |
| `--pcu-critical-ink` | Error text | critical 72% + black | critical 55% + ink |
| `--pcu-warning-soft` | Warnings and badges | warning 16% + raised | warning 12% + raised |
| `--pcu-warning-line` | Their borders | warning 70% + raised | warning 40% + raised |
| `--pcu-warning-ink` | Their text | warning 42% + black | warning 65% + ink |

**Fine-tuning: the other colours.**

| Variable | Colours | Light | Dark |
|---|---|---|---|
| `--pcu-surface-2` | Hover, quiet fills, lines inside panels | `#f4f3ef` | `#2a2a27` |
| `--pcu-ink-3` | Muted and disabled text, axis lines and ticks | `#8a8984` | `#76756f` |
| `--pcu-inverse` | Chips over the chart: the x-trace's time, toasts, hints | `var(--pcu-ink)` | `var(--pcu-ink)` |
| `--pcu-inverse-ink` | Text on those chips | `#ffffff` | `#1a1a19` |
| `--pcu-inverse-accent` | A toast's action | `#9cc3f5` | `#1d5fb3` |
| `--pcu-scrim` | Behind a dialog or sheet | `rgba(0, 0, 0, 0.28)` | `rgba(0, 0, 0, 0.55)` |
| `--pcu-serious` | High priority alarms | `#ec835a` | `#f18a59` |
| `--pcu-good` | The Live dot | `#1baf7a` | `#2cc48c` |
| `--pcu-limit-hi` | Hi and Lo limits | `#a66f00` | `#e0a526` |
| `--pcu-limit-hihi` | HiHi and LoLo limits | `#c25a2b` | `#f07f4f` |
| `--pcu-state-off` | Off, false and 0 in a step lane without a colour of its own | `#c8c7c1` | `#4a4945` |
| `--pcu-future` | The part of a range not read yet | `#5b7fa6` | `#7b9cc4` |
| `--pcu-star` | A favourite's star | `#f2b822` | `#f2b822` |
| `--pcu-star-ink` | Its text | `#a86f00` | `#f2c14e` |
| `--pcu-tree-provider` | A tag provider's icon in the tag tree | `#6250d6` | `#9887ef` |
| `--pcu-tree-folder` | A folder's icon | `#d9a400` | `#d9a400` |

Pen colours stay as chosen in both themes. The palette new pens take is the same too: each of
its colours reads on both surfaces (at least 3:1 on the dark one). State colours set on the
gateway page or in a binding stay as set; the chart's own grey for off and false, and a note's
grey when none was picked, follow the theme.

**Browsers.** The derived shades and a few tints use CSS `color-mix()`: Chrome and Edge 111,
Safari 16.2, Firefox 113 or later, and a Perspective app whose web view is as recent. In an
older one the light theme looks as before 1.2.1, the derived shades take fixed values (so they
do not follow a changed colour), and a few tints in the dark theme (the edges of the calendar's
range, a disabled Save) keep their light colour.

The sample project's `/dark` page shows the trend page in the dark theme, with its `theme` bound
to the session's as above (the page switches the session to Perspective's dark theme while it is
open).
