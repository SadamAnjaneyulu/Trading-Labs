# Trading Labs design system

The look and voice of the web app, and the rules that keep every page consistent. The tokens live in
`apps/web/src/app/globals.css`; the shared components live in `apps/web/src/components/ui.tsx`.

## Direction

A broker terminal you can read. The site is used for hours by one person who reads quickly, so pages have one action
colour, large plain type and thin lines instead of shadows. Light is white panes on a cool grey. Dark is neutral black.

1. **Green and red only ever mean money, pass and fail, or buyers against sellers in an order book.** The `caution`
   colour is a warning: brown in light, pale yellow in dark.
2. **One colour acts.** It is the main button, the open tab, links and the first line in a plot: petrol blue in light,
   amber in dark. The second line is brown in light and pale grey in dark. Dark has no blue outside plots: its surfaces are
   greys with equal red, green and blue.
3. **Every plot carries a plain note**: what it shows, and what it cannot tell you. Use `Note`, or the plot's `hint`.
4. **The answer comes first.** A result page opens with its verdict, then the numbers, then the evidence.

## Themes

Light, dark, or the computer's own setting. The switch is in the account menu, top right. The choice is kept in the
browser and is light until someone picks. `lib/theme.ts` sets `data-theme` on `<html>` before the first paint.

Components never name a hex colour. They use the tokens, which hold a light and a dark value. A canvas reads them with
`getComputedStyle`.

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `ink` | `#f3f6f7` | `#050505` | The page |
| `desk` | `#f3f6f7` | `#171717` | Table heads and tinted areas inside a pane |
| `panel` | `#ffffff` | `#0f0f0f` | Panes, tables, the top bar |
| `raise` | `#ebf0f2` | `#222222` | Hover, selected, notes |
| `line` / `line-soft` / `line-strong` | `#dce3e6` / `#ebf0f2` / `#b4c1c7` | `#2e2e2e` / `#1f1f1f` / `#525252` | Borders, row dividers, controls |
| `text` / `dim` / `mute` | `#12232c` / `#435660` / `#5a6c76` | `#ededed` / `#b9b9b9` / `#999999` | Text, from strong to quiet |
| `accent` / `accent-soft` | `#0b5f7a` / `#e2f0f4` | `#ffa028` / `#2e1f08` | Actions, links, first series |
| `second` | `#9e5406` | `#cfcfcf` | Second series |
| `bid` / `ask` | as `gain` / `loss` | as `gain` / `loss` | Order book sides |
| `gain` / `loss` / `caution` | `#0a7446` / `#be2e27` / `#8a5a00` | `#26b089` / `#f6605c` / `#ffe066` | Outcomes only |

Heatmaps and surfaces take their colours from `lib/heat.ts`: Rainbow (blue low, red high) or Viridis, picked beside the
plot and kept in the browser. They are the same in both themes. `heatText` picks black or white for a number printed on them.

`calm` and `storm` (blue and orange) mark calm and high volatility days. They are data colours too, the same in both themes, and are used nowhere else.

3D plots share `Box3D`: the axes, the turning and the sliders. `Surface3D` puts a sheet in it and `Bars3D` puts bars.

Every text colour passes WCAG AA (4.5 to 1) on `ink`, `panel` and `raise` in both themes. The tightest is `second` on `raise` in light. Keyboard
focus shows a 2 px outline on every control.

Corners are 6 px on controls and 8 px on panes.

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
