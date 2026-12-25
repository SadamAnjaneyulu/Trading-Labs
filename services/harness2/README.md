# harness2 for the site agent

Rewrites the agent's system prompt so it reads requests better. Judged by the site's Test questions
(`apps/web/src/lib/modelCases.ts`). `vendor/` is the core of harness2 (Apache 2.0, see `vendor/LICENSE`),
unchanged; its benchmarks and third party code are left out.

One run: ask the tuning questions, let harness2 propose, probe and compose a new prompt for one failing
question, then keep it only if it passes that question and breaks no other, including every third
question, which the loop never sees. It prints a diff. **Nothing is applied**: the user approves it first.

```bash
cd apps/web && npm ci        # the agent itself
GEMINI_API_KEY=... python3 services/harness2/tune.py --provider gemini_lite
```

Differences from upstream: the editor is one Gemini call with the files inline (no OpenCode session), its
selector is replaced by the known answers, and its lesson library is not used.

**Run it on GitHub:** Actions, "Tune the agent (harness2)", Run workflow. It needs the repository secret
`GEMINI_API_KEY`. The report is in the run's summary and attached files (public, like the repository; it
holds only the prompt and the Test chats). It uses the same free daily allowance as the site.

No market data, results or saved lessons are sent to the model. No backtest runs and no try is counted.

Limits: each question is asked once per prompt, so a lucky pass is possible; confirm with the site's Test
button (3 in a row). Never yet run with a real model. Starting it from the chat is not built.

Tests (offline): `python3 -m pytest services/harness2/tests`
