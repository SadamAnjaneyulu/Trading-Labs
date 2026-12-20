# Trading Labs design system

The look and voice of the web app, and the rules that keep every page consistent. The tokens live in
`apps/web/src/app/globals.css`; the shared components live in `apps/web/src/components/ui.tsx`.

## Direction

An instrument panel at night. Traders trust tools that look engineered rather than decorated, so the
interface is quiet: a deep slate blue canvas, thin borders instead of shadows, one brass accent for the
brand and the main action on a page, and type built for numbers.

Three rules carry most of it:

1. **Brass means "act here" or "this is the brand".** It marks the primary button, the active nav item,
   the logo and the one headline figure on a result. Nothing else.
2. **Green and red only ever mean an outcome.** Gains, losses, gate passes and failures. Never decoration,
   never a button colour.
3. **Numbers are set in a monospaced, tabular face** so columns line up and figures never jump as they change.

## Colour

| Token | Hex | Use |
| --- | --- | --- |
| `ink` | `#0c111b` | Page background |
| `desk` | `#0f1522` | Sidebar, activity log, inputs, inset areas |
| `panel` | `#141b2a` | Cards and tables |
| `raise` | `#1b2334` | Secondary buttons, hover rows, active nav |
| `line` / `line-soft` / `line-strong` | `#253047` / `#1d2639` / `#36435f` | Borders: default, row dividers, hover |
| `text` / `dim` / `mute` | `#e8ecf3` / `#a3adc0` / `#808ca3` | Primary, secondary and tertiary text |
| `accent` / `accent-deep` | `#d4a85a` / `#b48b3f` | Brass: brand and primary actions |
| `gain` / `loss` / `caution` | `#3fbf8a` / `#ec6a74` / `#ee9a55` | Outcomes only |

Every text colour passes WCAG AA (4.5 to 1) on every surface it sits on: `dim` on `panel` is 7.6 to 1,
`mute` on `raise` 4.6 to 1, and dark text on the brass button 8.3 to 1. Keyboard focus shows a 2 px brass outline on every control.

## Type

- **IBM Plex Sans** for everything written. Loaded with `next/font`, so it is self hosted at build time.
- **IBM Plex Mono** for every figure: tables (`td.num`), KPI values (`.figure`) and anything with `.num`.
- Scale: page title 28 to 32 px semibold, section title 15 px semibold, body 15 px, labels 13 px medium,
  hints 12.5 px. Landing headlines go up to 52 px with tight tracking.
- Sentence case everywhere. No all caps labels.

## Components

| Class or component | What it is |
| --- | --- |
| `btn-primary` | The one main action in a section. Brass. |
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
