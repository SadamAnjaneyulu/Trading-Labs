# Trading Labs design system

The look and voice of the web app, and the rules that keep every page consistent. The tokens live in
`apps/web/src/app/globals.css`; the shared components live in `apps/web/src/components/ui.tsx`.

## Direction

Two themes with one set of parts. Dark is the evidence terminal: graphite panes, amber for the action, soft corners.
Light is the research report: white paper, ink for the action, square corners and hairline rules. The site is used for
hours by one person who reads quickly, so pages have one action colour, large plain type and thin lines instead of shadows.

1. **Green and red only ever mean money, pass and fail, or buyers against sellers in an order book.** The `caution`
   colour is a warning: ochre in light, pale yellow in dark.
2. **One colour acts.** It is the main button, the open tab, links and the first line in a plot: ink in light, amber in
   dark. No blue or violet anywhere, plots and heatmaps included.
3. **Screens show live readings, not lessons.** A screen opens with one sentence on what is happening now, `LiveLine`.
   How to read a plot belongs in the docs, so `Note` renders nothing. Facts about the data itself stay: a cut off
   series, the dates a model was fitted on, a stale feed.
4. **The answer comes first.** A result page opens with its verdict, then the numbers, then the evidence.

## Themes

Light, dark, or the computer's own setting. The switch is in the account menu, top right. The choice is kept in the
browser and is light until someone picks. `lib/theme.ts` sets `data-theme` on `<html>` before the first paint.

Components never name a hex colour. They use the tokens, which hold a light and a dark value. A canvas reads them with
`getComputedStyle`.

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `ink` | `#ffffff` | `#08090a` | The page |
| `desk` | `#f7f7f5` | `#0c0d0f` | Table heads and wells inside a pane |
| `panel` | `#ffffff` | `#101113` | Panes, tables, the top bar |
| `raise` | `#f3f3f1` | `#16181b` | Hover and selected |
| `line` / `line-soft` / `line-strong` | `#e4e3df` / `#efeeea` / `#a9aaae` | `#22252a` / `#1a1c20` / `#3a3e44` | Borders, row dividers, controls |
| `text` / `dim` / `mute` | `#141518` / `#4a4c52` / `#6c6e74` | `#ecebe8` / `#b4b1ab` / `#85827c` | Text, from strong to quiet |
| `accent` / `accent-soft` | `#141518` / `#efefec` | `#ffa028` / amber at 12% | Actions, links, first series |
| `second` | `#8a5d00` | `#cfcdc8` | Second series |
| `bid` / `ask` | as `gain` / `loss` | as `gain` / `loss` | Order book sides |
| `gain` / `loss` / `caution` | `#0f7a4f` / `#b8322a` / `#8a5d00` | `#34c493` / `#f2695a` / `#e8c547` | Outcomes only |

Heatmaps and surfaces take their colours from `lib/heat.ts`: Amber (graphite low, amber high) or Red to green, picked
beside the plot and kept in the browser. They are the same in both themes. `heatText` picks black or white for a number
printed on them.

`calm` and `storm` (grey and amber) mark calm and high volatility days. They are data colours too, and are used nowhere else.

Figures use IBM Plex Mono with tabular digits and a slashed zero (`.num`, `td.num`, `.figure`). Words use Anek Latin.

3D plots share `Box3D`: the axes, the turning and the sliders. `Surface3D` puts a sheet in it and `Bars3D` puts bars.

Every text colour passes WCAG AA (4.5 to 1) on `ink`, `panel` and `raise` in both themes. The tightest is `second` on `raise` in light. Keyboard
focus shows a 2 px outline on every control.

Corners come from `--r-ctl` and `--r-pane`: 0 and 2 px in light, 7 and 10 px in dark.

## Places

`lib/nav.ts` is the one list of pages. The top bar, the tabs under it, the phone menu and the search box all read it.

| Section | Pages |
| --- | --- |
| Desk | What to test, strategy counts, what needs you, latest runs |
| Markets | An instrument list, and for the chosen one: Day view, Next day, Option chain, Volatility surface, GARCH, Monte Carlo, Order book, Past days |
| Research | Agent, New test, Runs, Robustness, Performance, Factors, Import trades |
| Strategies | All strategies, Pipeline, Paper trading, Live |
| Portfolio | Portfolio (balance, P&L, orders), Brokers (connections), Prop desk, Prop sim |
| Data | Stored data, Groww live |

Settings and Gates are in the account menu. On a phone the first four sections sit in a bar at the bottom, the rest under More.

## Type

**Anek Latin** for everything, loaded with `next/font` so it is served from this site. Figures use the same face with
tabular numbers, so columns line up. A fixed width face is for code only. Body text is 15 to 16 px and nothing is below
13 px. Sentence case everywhere.

## Components

| Class or component | What it is |
| --- | --- |
| `btn-primary` | The one main action in a section. |
| `btn` | Secondary actions. |
| `btn-ghost` | Quiet actions inside tables and confirmations: Edit, Remove, Keep, Cancel. |
| `btn-danger` | Only the final, confirming click of a delete. |
| `btn-sm` | Compact size for table rows. |
| `panel`, `panel-title` | A card with its heading. |
| `field`, `input` | A labelled form control. Every input sits inside a `field` label. |
| `table`, `table-wrap`, `table-scroll` | Data tables, their bordered wrapper, and a sticky header when the table scrolls. |
| `chip` | A small tag, such as a market or instrument. |
| `note`, `Note` | The plain words under a plot. |
| `Verdict` | The result in one sentence at the top of a result page. |
| `Metrics` | A grid of labelled figures. |
| `hint` | Small explanatory text under a control. |
| `PageHeader` | Title, one line of context, and the page's main action on the right. |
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
- **The activity log** in the account menu keeps one line per action for the session. A dot on the account
  button means something new is in it.

## Voice

Write the way a careful head of research would brief a colleague: plain words, active voice, one idea
per sentence. Describe what a thing does, never sell it. Say "could be luck", not "risky". Never promise
returns. No em dashes, and no hyphens used as dashes.
