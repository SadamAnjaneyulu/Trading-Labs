# Trading Labs design system

The look and voice of the web app, and the rules that keep every page consistent. The tokens live in
`apps/web/src/app/globals.css`; the shared components live in `apps/web/src/components/ui.tsx`.

## Direction

Two themes with one set of parts. Light is the petrol desk: white panes on a cool grey page, petrol for the action.
Dark is obsidian: near black panes, amber for the action. Both have rounded panes, thin lines and one soft shadow.
The site is used for hours by one person who reads quickly, so pages have one action colour and large plain type.

1. **Green and red only ever mean money, pass and fail, or buyers against sellers in an order book.** The `caution`
   colour is a warning: ochre in light, pale yellow in dark.
2. **One colour acts.** It is the main button, the open tab, links and the first line in a plot: petrol in light, amber
   in dark. No violet anywhere, plots and heatmaps included.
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
| `ink` | `#f3f6f7` | `#050505` | The page |
| `desk` | `#f7f9fa` | `#0a0a0a` | Table heads and wells inside a pane |
| `panel` | `#ffffff` | `#0e0e0e` | Panes, tables, the top bar |
| `raise` | `#ebf0f2` | `#1e1e1e` | Hover and selected |
| `line` / `line-soft` / `line-strong` | `#dce3e6` / `#edf1f3` / `#b4c1c7` | `#2a2a2a` / `#191919` / `#4a4a4a` | Borders, row dividers, controls |
| `text` / `dim` / `mute` | `#12232c` / `#435660` / `#5a6c76` | `#ededed` / `#b9b9b9` / `#999999` | Text, from strong to quiet |
| `accent` / `accent-soft` | `#0b5f7a` / `#e2f0f4` | `#ffa028` / amber at 14% | Actions, links, first series |
| `second` | `#a24f07` | `#c9c9c9` | Second series |
| `bid` / `ask` | as `gain` / `loss` | as `gain` / `loss` | Order book sides |
| `gain` / `loss` / `caution` | `#0a7446` / `#be2e27` / `#8a5a00` | `#26b089` / `#f6605c` / `#ffe066` | Outcomes only |

Heatmaps and surfaces take their colours from `lib/heat.ts`: Amber (graphite low, amber high) or Red to green, picked
beside the plot and kept in the browser. They are the same in both themes. `heatText` picks black or white for a number
printed on them.

`calm` and `storm` (grey and amber) mark calm and high volatility days. They are data colours too, and are used nowhere else.

3D plots share `Box3D`: the axes, the turning and the sliders. `Surface3D` puts a sheet in it and `Bars3D` puts bars.

Every text colour passes WCAG AA (4.5 to 1) on `ink`, `panel` and `raise` in both themes. The tightest is `mute` on
`raise` in light. Keyboard focus shows a 2 px outline on every control.

Corners come from `--r-ctl` (7 px) and `--r-pane` (10 px), the same in both themes.

## Logo

A pen-drawn alpha, then "Trading Labs" in Space Grotesk Bold, both as paths in `components/Brand.tsx`. `Logo` is
the alpha with the name, `Mark` the alpha alone. They take the text colour, except that the alpha in `Logo` is petrol
on light (`.brand-alpha`). The tab icon
and the app icon are a white alpha on petrol (`#0b5f7a`): `app/icon.svg` and `app/apple-icon.png`. Do not redraw the
alpha, set the name in another face, or colour it amber or orange (Seeking Alpha uses an orange alpha).

## Places

`lib/nav.ts` is the one list of pages. The top bar, the tabs under it, the phone menu and the search box all read it.

| Section | Pages |
| --- | --- |
| Desk | What to test, strategy counts, what needs you, latest runs |
| Markets | An instrument list, and for the chosen one: Day view, Next day, Option chain, Volatility surface, GARCH, Order book, Past days |
| Research | Agent, New test, Runs, Robustness, Performance, Factors, Import trades |
| Strategies | All strategies, Pipeline, Paper trading, Live |
| Portfolio | Portfolio (balance, P&L, orders), Brokers (connections), Prop desk, Prop sim |
| Data | Stored data, Groww live |

Settings and Gates are in the account menu. On a phone the first four sections sit in a bar at the bottom, the rest under More.

## Type

**Inter** sets every word and figure; figures (`num`, `figure`, `td.num`) use tabular, slashed-zero digits so columns
line up. **IBM Plex Mono** is kept for code only. Both load with `next/font`, so they are served from this site.

One scale of eight steps. Use the token, never a pixel value, so a page cannot drift between two sizes.

| Token | Size | Use |
| --- | --- | --- |
| `text-caption` | 13 px | Axis notes, table footers, phone tab labels. The smallest text in the app. |
| `text-label` | 14.5 px | Field labels, metric names, table heads, hints, small buttons |
| `text-body` | 15 px | Table cells, buttons, controls, body text |
| `text-lead` | 16 px | The line under a page title, the top bar, longer prose |
| `text-title` | 18 px | Pane and plot titles, verdicts |
| `text-heading` | 20 px | Section headings inside a page |
| `text-figure` | 22 px | The value in a metric tile (`Kpi`, `Metrics`) |
| `text-page` | 26 px | The page title |

The landing page and the large balance figures on Portfolio and Funded keep their own display sizes. Weights: 400 for
text, 500 for figures in tiles and table heads, 600 for titles and the open tab. Sentence case everywhere, no capital
letter labels.

## Shape and depth

Corners are 2 px on plot marks, 4 px on chips, badges and meters, 7 px on controls and 10 px on panes. Panes have a
thin line and a faint shadow (`--shadow-pane`). Only what floats over the page (menus, search, popovers) carries the
strong shadow, `shadow-pop`.

## Plots

Gridlines are dashed and quiet; the zero line is solid and stronger, so gains and losses split at a glance. The main
series uses `accent`, a second series `second`. The price chart sets its axis prices and times in the figure face,
and its crosshair labels in the text colour, so they read in both themes.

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
