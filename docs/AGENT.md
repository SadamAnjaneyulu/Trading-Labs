# The chat agent

The site's research chat runs on the engine (`services/engine/engine/qa_agent.py`). `AGENT_MODE=desk` brings back
the older desk agent described further down.

* A buy or sell at one time and close at another uses a tested tool (`backtest_intraday`, `backtest_windows`),
  not code the model writes. Option trades carry 1 point of slippage an order and the published charges unless
  the user asks otherwise. ES and NQ run on the Time windows code (`docs/TIME_WINDOWS.md`), 09:30 to 16:00 New
  York time, with its costs; `by_weekday` adds each weekday's rows.
* For anything the tools do not cover it writes its own code, and may add its own view. Such code is not tested
  code and the answer says so.
* What it reads is recorded under Runs ("Agent chat"), so those days count as seen. Each row of a tested table
  counts as a try; variants tried inside its own code are not counted one by one. If the record cannot be written,
  no answer is shown.
* The desk adds the tool's table and a "What I ran" line to the answer itself, so a table cannot be retyped and a
  misread rule shows.
* Held back days are left out of every loader and tool.
* A number in an answer must have been printed by code that ran for that message.
* `eval/agent_eval.py` is its fixed test: 21 questions marked against separately computed answers (GitHub,
  "Agent answer test"). Run it before and after any change to the agent. No model is right every time; the test
  says how often this one is.

# The desk agent

The research chat's agent lives in `apps/web/src/lib/agent/`. Every question goes through the same five stages.

| Stage | What happens | File |
|---|---|---|
| 1. Route | Answers the desk gives with no model: a whole rule drafted from your words, the opening range breakout on every stock, the band fade on each index, a change to a waiting card. Otherwise the skills your words ask for are loaded. | `desk.ts`, `skills.ts` |
| 2. Spec | The model drafts the rule as a test card through `test_idea`. Code fills it from your words, says where each part came from and lists what the test cannot hold. | `draft.ts`, `card.ts` |
| 3. Act | The research tools run, the same ones the API and MCP server use. The model never sees a result. | `agentTools.ts`, `blind.ts` |
| 4. Verify | Each reply is checked before it stands: off topic calls on a market question, a claimed run that never started, a question asked when the rule was whole. A drafted card is read again by a second small model that sees only your words. | `gates.ts`, `review.ts` |
| 5. Report | Once a tool has a result, the desk writes the answer from it, not the model. | `answer.ts` |

## Skills

A free model picks the right tool far more often from four tools than from forty, and Groq's free plan cannot take every tool in one request. So tools come in skills: test, checks, lock, code, code_files, study, results, strategies, compare, ml, bulk, options, jobs, paper, gates and prop. A question starts with the test skill, whatever the last answer used, and any skill its words ask for. The model can load another with `use_skill`. Each skill carries a one line guide that is sent only while it is loaded.

## Card review

A drafted card goes to Groq's smaller model, then Gemini Flash-Lite, with only your words and the card. Their free allowances are counted apart from the main model's. The review can only add a "Not on the card" line, never change a setting, and each line must quote words you wrote. A review that fails or times out adds nothing. After a change by hand, a card with review lines is reviewed again; if no model can do it, the old lines stay. Typing "run it" stops on a review line just as on the desk's own list.

## Memory

The newest messages go to the model whole. Your earlier requests that no longer fit go as one short note. Results never go in. Your corrections (lessons) are about how to read requests, never about what made money.

## Free models

Groq `openai/gpt-oss-120b` first, then Gemini Flash, Gemini Flash-Lite, Cloudflare Workers AI and Groq `openai/gpt-oss-20b`. A per minute limit is waited out; anything else moves to the next provider. At most 10 model calls per question.
