# Trading Labs design system

The look and voice of the web app, and the rules that keep every page consistent. The tokens live in
`apps/web/src/app/globals.css`; the shared components live in `apps/web/src/components/ui.tsx`.

## Direction

A trading terminal. A desk tool is read for hours, so the screen is neutral and quiet: a near black
canvas with no colour tint, grey text, thin borders instead of shadows, square corners and figures in
a fixed width face. Colour carries information, never decoration.

Three rules carry most of it:

1. **Green and red only ever mean P&L or pass and fail.** Gains, losses, gate passes and failures. Amber
   means a warning. Research plots use labeled color scales for numeric values. Cyan and orange distinguish bid and ask depth.
2. **White means "act here".** The primary button and the active nav item are white or light grey on
   black. Secondary actions are grey outlines.
3. **Numbers are set in a monospaced, tabular face** so columns line up and figures never jump as they change.
   Section labels, nav groups and table headers use small monospaced capitals, like a terminal.

## Colour

| Token | Hex | Use |
| --- | --- | --- |
| `ink` | `#0a0a0a` | Page background |
| `desk` | `#0d0d0d` | Sidebar, activity log, inputs, inset areas |
| `panel` | `#111111` | Cards and tables |
| `raise` | `#191919` | Secondary buttons, hover rows, active nav |
| `line` / `line-soft` / `line-strong` | `#262626` / `#1c1c1c` / `#3d3d3d` | Borders: default, row dividers, hover |
| `text` / `dim` / `mute` | `#e6e6e6` / `#a3a3a3` / `#8a8a8a` | Primary, secondary and tertiary text |
| `accent` / `accent-deep` | `#e6e6e6` / `#bdbdbd` | Primary action, active nav, focus outline |
| `gain` / `loss` / `caution` | `#22c55e` / `#ef4444` / `#f59e0b` | Outcomes and warnings only |

Every text colour passes WCAG AA (4.5 to 1) on every surface it sits on: `mute` on `raise` is 5.1 to 1,
`dim` on `panel` 7.9 to 1, and near black text on the white button over 15 to 1. Keyboard focus shows a 2 px light outline on every control.

Corners are 3 px on controls and 4 px on panels.

## Names

Pages use the plain word a desk would use: Desk, Live, Pipeline, Strategies, Agent, Performance,
Robustness, Gates, Prop sim, Data. Groups: Trade, Research, Validate, Prop, Data.

## Logo

A plain square with the letters TL in the monospaced face. No gradient, no colour.

## Type

- **IBM Plex Sans** for everything written. Loaded with `next/font`, so it is self hosted at build time.
- **IBM Plex Mono** for every figure: tables (`td.num`), KPI values (`.figure`) and anything with `.num`,
  plus section labels, nav group labels and table headers in small capitals.
- Scale: page title 28 to 32 px semibold, section title 15 px semibold, body 15 px, labels 13 px medium,
  hints 12.5 px. Landing headlines go up to 52 px with tight tracking.
- Sentence case for all written text. Small capitals only for the monospaced labels above.

## Components

| Class or component | What it is |
| --- | --- |
| `btn-primary` | The one main action in a section. primary. |
| `btn` | Secondary actions. |
| `btn-ghost` | Quiet actions inside tables and confirmations: Edit, Remove, Keep, Cancel. |
| `btn-danger` | Only the final, confirming click of a delete. |
| `btn-sm` | Compact size for table rows. |
| `panel`, `panel-title` | A card with its heading. |
| `field`, `input` | A labelled form control. Every input sits inside a `field` label. |
| `table`, `table-wrap`, `table-scroll` | Data tables, their bordered wrapper, and a sticky header when the table scrolls. |
| `chip` | A small tag, such as a market or instrument. |
| `hint` | Small explanatory text under a control. |
| `PageHeader` | Breadcrumb, title, one line of context, and the page's main action on the right. |
| `Kpi` | A labelled figure. |
| `GateBadge` | The gate verdict as a pill with a status dot. |
| `Empty` | An empty state that says what to do next, usually with a button. |
| `ErrorNote` | An error that says what went wrong and how to fix it. |
| `Saved` | A green tick with a short confirmation, shown beside the button that caused it. |

## Behaviour rules

- **Every save confirms on screen.** A `Saved` message appears beside the button, and the activity log
  records it. Editing again clears the message.
- **Every delete asks once, inline.** The first click turns the button into "Delete for good" and "Keep
  it". No browser pop ups.
- **Every running action says so.** Buttons change their label while working: Saving, Computing, Running.
- **Errors are specific.** They name the field or the step and what to change.
- **The activity log** at the bottom of every app page keeps one line per action for the session. It
  starts collapsed with the latest line visible.

## Voice

Write the way a careful head of research would brief a colleague: plain words, active voice, one idea
per sentence. Describe what a thing does, never sell it. Say "could be luck", not "risky". Never promise
returns. No em dashes, and no hyphens used as dashes.
