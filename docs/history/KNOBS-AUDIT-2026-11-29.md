# dsh-dot: configuration keys, prompts, commands — audit

Audited: `dev` at **0df3810** ("0.26.5-dev.1"). Nothing in the checkout was modified. The helper scripts it was made with are not kept; what each did:
- `keys.mjs`: the keys and defaults blocks
- `hits.mjs`, `reads.mjs`: token hits and `cfg.`/`config.` read sites
- `facts.mjs`, `told.mjs`: schema, SETTINGS.md, docs, patch, tests and user-facing mentions
- `prompt-refs.mjs`, `prompt-refs2.mjs`, `deadfns.mjs`, `fam.mjs`: Part B
- `classes.mjs`: the hand classification, one line of reasoning per key
- `report.mjs`: renders the tables below

How keys reach code: every component builds `cfg = { ...defaults, ...<old file>, ...setValues(config), ...sectionOf('<section>') }` in its `apply`. The sites are src/dot/core.js:222, src/interlude/core.js:170, src/memory/memory.js:305, src/phone/phone.js:400, src/computer/vm.js:220, src/computer/gate.js:329, src/qq/qq.js:536, src/compat/qq-bridge.js:231, and `normalize(sectionOf('llm'))` at src/llm-gate.js:79–86 and :119.

`cfg` leaves its component in these ways, and all of them were followed:
- dot hands `cfg` to its parts through the `dot` object (core.js:255). They destructure it at arrive.js:27, hands-wiring.js:44, status.js:74, voice.js:27, turns.js:42 and sessions.js:26, and it also goes to `createSleep` (core.js:331), `watchBudget` (core.js:324) and `createNotifier` (core.js:241).
- memory hands `cfg` to `createRecall`/`createFacts` (memory.js:408–409). recall.js:404 also reads `cfg[def]` dynamically, with `def` one of the literals 'recallModel' and 'recallRerankModel' (recall.js:405–406).
- phone passes the whole `cfg` to `avdConfig` (phone.js:667 → destructured at :179) and to `phoneGate` (phone.js:958 → :200).
- computer passes it to its backends (vm.js:148).
- gate passes it to `compile`/`risk` (gate.js:264–326).
- compat passes it to `hiddenFor` (qq-bridge.js:261 → destructured at :181).
- Through services: `dshDot().awakeHours` and `.taskTtlMs` are exported at core.js:436–438 and read at interlude/core.js:247–248 and memory.js:443. `sectionOf('interlude').price` is read at dot/core.js:233, and `sectionOf('dot').home` at src/prompts.js:26.

The scan found no `cfg[key]` with a key it could not resolve. The one sanitiser loop over keys (qq.js:539 `sanitise(key, …)`) takes the literal keys listed at :540–547.

Classes used:
- **dead**: never read.
- **const (safe)**: read, but not on the page, not in SETTINGS.md or README, not told to users; an internal number or switch; no test sets it.
- **const (seam)**: the same, but tests set it to make timing short or to reach a branch.
- **keep (doc only)**: read and not on the page, but a row in docs/SETTINGS.md or in a component doc's config table documents it. By the brief's rule it is not a constant candidate while that row exists, yet it is an internal tuning number or switch: the "documented knob" layer the lead may want to thin out together with its doc row.
- **keep**: user-facing (page, or a how-to in the docs), a real deployment choice, or a kill-switch.
- **unclear**: an open question is noted.

## Summary

### Counts per class

| component (file) | keys | dead | const (safe) | const (seam) | keep (doc only) | keep | unclear |
|---|---|---|---|---|---|---|---|
| dot (`src/dot/core.js`) | 48 | 0 | 4 | 2 | 18 | 23 | 1 |
| interlude (`src/interlude/core.js`) | 16 | 3 | 0 | 0 | 4 | 9 | 0 |
| memory (`src/memory/memory.js`) | 39 | 0 | 4 | 6 | 17 | 12 | 0 |
| phone (`src/phone/phone.js`) | 45 | 2 | 2 | 0 | 13 | 28 | 0 |
| computer (`src/computer/vm.js`) | 19 | 0 | 6 | 1 | 0 | 12 | 0 |
| gate (`src/computer/gate.js`) | 10 | 0 | 3 | 0 | 6 | 1 | 0 |
| qq (`src/qq/qq.js`) | 24 | 0 | 3 | 1 | 4 | 16 | 0 |
| compat (`src/compat/qq-bridge.js`) | 6 | 0 | 0 | 0 | 1 | 5 | 0 |
| llm (`src/llm-gate.js`) | 6 | 0 | 0 | 0 | 1 | 5 | 0 |
| **total** | **213** | **5** | **22** | **10** | **64** | **111** | **1** |

### The findings that matter most

1. **5 dead keys, all already admitted dead in the docs or in their own comment.** `interlude.maxTokens`, `interlude.imBot`, `interlude.imTarget` (src/interlude/core.js:62,75,76; no read anywhere; docs/interlude.md:47 says "不再读取") and `phone.leaseIdleMs`, `phone.leaseWaitMs` (src/phone/phone.js:82,83; their own comments say "no longer read"; docs/SETTINGS.md:118 says "不再读取"). To delete them you also delete docs/interlude.md:47 and docs/SETTINGS.md:118, and the config passed at test/phone.test.js:593 (it passes them only to show they have no effect). Not dead: `interlude.price`, which dot also reads (src/dot/core.js:233).
2. **No dead prompt ids and no missing files.** Each of the 212 `src/prompts/*.txt` has at least one literal reference in live code (comments stripped; `src/`, not tests, not `scripts/prompts.mjs`). No id is built at runtime. The only non-literal calls choose from tables of literal ids: src/dot/text.js:69, :77 and src/dot/turns.js:56. test/prompts.test.js:15 already enforces this. Deleting prompt files will therefore not cut noise. Merging near-duplicates (Part B) might.
3. **32 constant candidates: 22 safe, 10 used as a test seam.**
   - Of the safe ones, 14 are documented nowhere: dot.gateScreenMs, sayMaxTokens, sayLines; phone.screenAfter, screenAfterMs; computer.name, user, mcpToolCallTimeoutMs, slim, homeVolume, shmSize; qq.installer, reconnectMs, requestTimeoutMs.
   - The other 8 safe ones: 4 memory keys appear only in the docs/memory.md:149–153 config dump; 3 gate tables are covered only by a `…` at docs/computer.md:148; and `dot.scope` is mentioned at docs/qq-bridge.md:32, for an effect it no longer has.
   - The seam ones need an injection point: budgetPollSeconds is set in 7 test files, memory.minTokensBetweenHandoffs in 3, waitPollMs in 2, and 7 keys in one test each.
4. **64 keys are knobs only because a doc row lists them** ("keep (doc only)").
   - 18 are in dot: `ownerQuietMs`/`ownerMaxWaitMs`/`ownerTypingMaxMs`/`ownerPreemptMax`, `notifyBatchMs`, `handsMaxMs`, `awaitMs`, `waitMaxMs`, `handsStuckHoldMs`, `turnStallMs`, `ownerLostMs`, `failureNoticeMs`, `interludeQueueMax`, `interludeTaskTtlMs`, `reachUnansweredMs`, `loopRepeat`, `howtoMinSteps`, `howtoMaxChars` (docs/SETTINGS.md:223–251).
   - 17 are in memory, mostly the recall tuning numbers at SETTINGS.md:170–186; 13 are phone timers and lists in docs/phone.md; 6 are gate tables named at docs/computer.md:148.
   - None of them is on the settings page.
5. **The settings page has no `memory` or `interlude` section.** src/settings-schema.js:19 covers phone/computer/gate/qq/dot/compat/llm only. So none of the 39 memory keys or 16 interlude keys is on the page, including the ones the docs present as user choices (`memory.handoffTokens`, `memory.coexist`, `interlude.freeTimesPerDay`, `interlude.idleMinutes`, `interlude.price`).
6. **`dot.scope` is vestigial.** Only the substring `im` is read (src/dot/sessions.js:42). It decides whether IM sessions are tracked, which memory then uses to skip a handoff (src/dot/core.js:484 → src/memory/memory.js:675). The value `home` that its comment describes (core.js:59) selects nothing: whether a session is dot's never depends on scope (sessions.js:54).
7. **Some config values cannot actually work, or are always overridden.** `computer.user` ('gem') goes to microsandbox (src/computer/backends/microsandbox.js:151), but `/home/gem` is hard-coded in src/computer/backends/docker.js:20 and is the default of `gate.vmHome` (src/computer/gate.js:42). So no other user can work. `computer.port`'s default is always replaced by cordis.patch.yml:275, and a `port` in dsh-dot.json is dropped (src/computer/vm.js:219).
8. **Docs that contradict the code:**
   - `memory.limits` is documented without `words: 600` (docs/SETTINGS.md:171, docs/memory.md:149; code: src/memory/store.js:27).
   - Auto-sharing of the session workspace is still described at docs/computer.md:13,49,97–99,139 and in the cordis.patch.yml:280 comment, but `computer.autoShare` defaults to false (src/computer/vm.js:42,310).
   - docs/DOT-PAGE.md:63,66 list `phone.crashDialog` and `computer.whenNotReady`, which exist nowhere in the code.
   - docs/DOT-PAGE.md:55 says the form shows "phone/computer/qq 全部", but the schema has 16/45, 8/19 and 14/24.
9. **`enabled` is an undeclared key in five components.** It is read as `cfg.enabled === false` at src/dot/core.js:224, src/interlude/core.js:171, src/memory/memory.js:309, src/phone/phone.js:401 and src/qq/qq.js:537, and documented in docs/SETTINGS.md:83,100,149,167,209,220. It is in no `defaults` object, so the settings page and the schema test cannot see it.
10. **Comments in the `src/dot/core.js` `defaults` are attached to the wrong keys:**
    - Line 81 is an orphan ("Notifications from these apps are conversations"): its key is gone, and it sits above `loopRepeat`.
    - Line 94, the `wait_for` comment, sits above `awaitMs`.
    - The tail of line 113 describes `sayDetailChars`.
11. **Commands:**
    - The `/dot` hint (src/dot/command.js:31) offers `people … drop <id>`, which does not exist, and omits `people merge` and `voicetest`.
    - docs/USAGE.md:48 omits `/dot owed` and `/dot close <id> [why]` (src/dot/command.js:36–38).
    - docs/INTERLUDE-DESIGN.md:48,98 use `/interlude now`, which no longer exists.

## Part A — every configuration key

Columns: **reads** = count and file:line of read sites outside the `defaults` block and tests (paths under `src/`; a status/diagnostic echo counts as a read and is noted in the reason where it is the only use). **page** = entry in `src/settings-schema.js`. **SETTINGS.md** = line of its row in the section table (or a `section.key` mention). **other docs** = user docs with lines; internal design notes in brackets. **patch** = line in `cordis.patch.yml`. **tests** = a test that sets it to a non-default value (seam = timing/plumbing shortcut; real = exercises another behaviour). **told** = user-facing text outside the settings page and docs that names the key (prompt-editor page notes in `scripts/prompts.mjs`, doctor hints, command/log messages). No file in `src/prompts/` names any configuration key.

### dot — `src/dot/core.js` (48 keys)

| key | default | gist of its comment | reads | page | SETTINGS.md | other docs | patch | tests | told | class: reason |
|---|---|---|---|---|---|---|---|---|---|---|
| `home` | `''` | default ~/dot | 2: dot/core.js:229 prompts.js:26 (sectionOf('dot').home) | — | :221 | prompts.md:5 | :314 | seam: every harness sets a temp home | — | keep: her home folder; SETTINGS.md + cordis.patch.yml (DSH_DOT_HOME) |
| `scope` | `'home+im'` | which sessions are dot's: 'home' (cwd inside home), 'im' (opened from an … | 2: dot/sessions.js:42 dot/status.js:142 | — | — | qq-bridge.md:32 (internal: DESIGN.md) | — | — | — | **const (safe)**: vestigial: only the substring 'im' is read (sessions.js:42 → IM-session tracking for memory handoff skip, core.js:484 → memory.js:675); 'home' no longer selects anything — dot's sessions are only the ones the plugin makes (sessions.js:54). Caveat: docs/qq-bridge.md:32 still tells users about `dot.scope: all`, an effect it no longer has |
| `imBot` | `''` | dsh-im Bot ID; default: the first bot that has a saved delivery … | 2: dot/core.js:186 dot/core.js:189 | — | :252 | — | — | — | — | keep: which dsh-im bot gets notices: deployment choice; SETTINGS.md:252 |
| `imTarget` | `''` | dsh-im Target ID; default: that bot's first saved target | 2: dot/core.js:186 dot/core.js:192 | — | :252 | — | — | — | — | keep: which dsh-im target: deployment choice; SETTINGS.md:252 |
| `budgetPollSeconds` | `15` | — | 1: dot/budget.js:29 | — | — | (internal: DESIGN.md) | — | seam: 0 / 0.05 / 3600 in 7 test files (dot.test.js:40, hands-core.test.js:51, hands-thingof.test.js:174, lanes.test.js:140, prompts-page.test.js:23, …) | — | **const (seam)**: dsh-budget poll interval; DESIGN.md only |
| `autoUnblockDaily` | `true` | — | 2: dot/budget.js:13 dot/budget.js:22 | — | — | (internal: DESIGN.md) | — | — | — | **unclear**: undocumented policy switch (lift a daily dsh-budget block the next day); need: does anyone run with false? |
| `notifyBatchMs` | `1000` | notifications arriving within this window wake her once, together | 1: dot/arrive.js:129 | — | :239 | phone.md:13 (internal: DESIGN.md) | — | seam: 5 in 5 files (dot.test.js:40, hands-core.test.js:51, …) | — | keep (doc only): internal debounce; SETTINGS.md:239 |
| `gateScreenMs` | `5000` | a tap of her hands is judged by the screen as read … | 1: dot/hands-wiring.js:564 | — | — | — | — | — | — | **const (safe)**: screen-freshness window before judging a tap; documented nowhere |
| `ackHoldMs` | `15000` | his words opened a thing: the answer waits this long, so a … | 2: dot/voice.js:211 dot/voice.js:219 | yes | :231 | (internal: DESIGN.md) | — | seam: 0 in hands-core.test.js:51, hands-thingof.test.js:174, lanes.test.js:140; real: 60 at hands-core.test.js:480 | — | keep: settings page |
| `pushesKept` | `12` | an app's own pushes (not a person writing) wake no one: the … | 1: dot/arrive.js:321 | yes | :240 | phone.md:13 (internal: DESIGN.md) | — | — | scripts/prompts.mjs:97 | keep: settings page |
| `ownerQuietMs` | `1500` | His messages have their own buffer: delivered once he has been quiet … | 2: dot/arrive.js:34 dot/status.js:145 | — | :241 | (internal: DESIGN.md) | — | seam: 5 in 5 files (dot.test.js:40 …); dot.test.js:483 restores the default | — | keep (doc only): his-message debounce; SETTINGS.md:241 |
| `ownerMaxWaitMs` | `6000` | — | 2: dot/arrive.js:34 dot/status.js:145 | — | :242 | (internal: DESIGN.md) | — | seam: 30 in 5 files (dot.test.js:40 …) | — | keep (doc only): debounce cap; SETTINGS.md:242 |
| `ownerTypingMaxMs` | `15000` | — | 2: dot/arrive.js:34 dot/status.js:145 | — | :243 | (internal: DESIGN.md) | — | only the default (dot.test.js:483) | — | keep (doc only): debounce cap while typing; SETTINGS.md:243 |
| `ownerPreemptMax` | `2` | Read before you speak, one count for every way her words go … | 2: dot/status.js:145 dot/voice.js:68 | — | :244 | qq.md:47 (internal: DESIGN.md) | — | — | — | keep (doc only): internal count; SETTINGS.md:244, qq.md |
| `phoneHomeAfterMs` | `180000` | her phone goes back to its home screen this long after her … | 3: dot/hands-wiring.js:281 dot/hands-wiring.js:283 dot/hands-wiring.js:340 | yes | :222 | phone.md:79 (internal: DESIGN.md) | — | seam: 40 at lanes.test.js:233 | — | keep: settings page |
| `awakeHours` | `DEFAULT_AWAKE` | her usual day ('HH:MM-HH:MM', may wrap midnight): when she gets up, and … | 7: dot/core.js:223 dot/core.js:339 dot/core.js:438 dot/sleep.js:37 dot/sleep.js:43 interlude/core.js:247 (dshDot().awakeHours) memory/memory.js:443 (dot().awakeHours) | yes | :237 | interlude.md:17 memory.md:21 phone.md:13 (internal: DESIGN.md, ROADMAP.md) | — | seam: '00:00-24:00' in every harness; real: night hours dot.test.js:821,837 | scripts/prompts.mjs:133 | keep: settings page; read by interlude and memory through the dshDot service |
| `sleepAfterQuietMinutes` | `30` | past her usual hours, this long with nothing going on and she … | 1: dot/sleep.js:46 | yes | :238 | memory.md:21 phone.md:13 (internal: DESIGN.md) | — | real: 2 at dot.test.js:821, 1 at wake.test.js:66 | scripts/prompts.mjs:81 | keep: settings page |
| `loopRepeat` | `5` | the same call (digits aside) this often in one turn: further ones … | 2: dot/hands-wiring.js:533 dot/hands-wiring.js:535 | — | :245 | (internal: DESIGN.md) | — | seam/real: 3 at dot.test.js:655 | scripts/prompts.mjs:109 | keep (doc only): internal limit; SETTINGS.md:245; prompt-page note scripts/prompts.mjs:109 |
| `replyCheck` | `true` | What she says to him is checked in code before it goes … | 3: dot/voice.js:36 dot/voice.js:71 dot/voice.js:134 | yes | :225 | interlude.md:16 qq.md:53 (internal: DESIGN.md) | — | — | — | keep: settings page; kill-switch |
| `lean` | `true` | Her conversation keeps only her own tools (tool-prefixes.js HER_TOOLS): the rest of … | 3: dot/sessions.js:63 dot/sessions.js:67 dot/sessions.js:128 | yes | :226 | prompts.md:41 qq.md:49 (internal: DESIGN.md) | — | — | scripts/prompts.mjs:119 scripts/prompts.mjs:120 | keep: settings page; kill-switch back to the pre-lean behaviour ('every conversation sees everything, as before') |
| `handsMaxMs` | `600000` | Her devices are operated by her hands (hands.js), a whole thing at … | 1: dot/hands-wiring.js:331 | — | :223 | (internal: DESIGN.md) | — | — | — | keep (doc only): internal limit; SETTINGS.md:223 |
| `awaitMs` | `86400000` | an answer someone owes a thing is waited for this long (it … | 1: dot/hands-wiring.js:469 | — | :251 | (internal: DESIGN.md) | — | — | — | keep (doc only): internal limit; SETTINGS.md:251 |
| `waitMaxMs` | `120000` | — | 2: dot/hands-wiring.js:419 dot/hands-wiring.js:427 | — | :251 | (internal: DESIGN.md) | — | seam: 200 at hands-core.test.js:655, hands-thingof.test.js:184,203 | — | keep (doc only): internal limit; SETTINGS.md:251 |
| `waitPollMs` | `2000` | — | 1: dot/hands-wiring.js:439 | — | — | (internal: DESIGN.md) | — | seam: 10 at hands-core.test.js:655, hands-thingof.test.js:184,203 (3 sites, 2 files) | — | **const (seam)**: wait_for poll interval; DESIGN.md only |
| `handsStuckHoldMs` | `1800000` | a thing that ended stuck leaves the phone on its page this … | 1: dot/hands-wiring.js:340 | — | :230 | — | — | — | — | keep (doc only): internal timer; SETTINGS.md:230 |
| `handsEffort` | `'low'` | The reasoning effort her hands' requests are sent with ('' or false … | 1: dot/hands-wiring.js:272 | — | mention :260 | — | — | real: 'nope' / false at hands-core.test.js:171,175 | settings-schema.js:85 (label of llm.workEffort) | keep: model-dependent reasoning effort; SETTINGS.md:260 and settings-page text (llm.workEffort label) |
| `herEffort` | `'low'` | The same for her own conversation. With none, in a conversation that … | 1: dot/sessions.js:117 | — | mention :260 | — | — | real: false at hands-core.test.js:171,175 | — | keep: model-dependent reasoning effort; SETTINGS.md:260 |
| `sayEffort` | `'off'` | What she says is written by a call of its own that … | 3: dot/status.js:86 dot/status.js:90 dot/voice.js:128 | — | mention :260 | — | — | — | — | keep: model-dependent reasoning effort; SETTINGS.md:260 |
| `sayMaxTokens` | `600` | — | 2: dot/status.js:90 dot/voice.js:128 | — | — | — | — | — | — | **const (safe)**: output cap of the say call; documented nowhere |
| `sayDetailChars` | `800` | — | 1: dot/voice.js:92 | yes | :232 | (internal: DESIGN.md) | — | — | — | keep: settings page |
| `sameErrorNudge` | `3` | her hands hit the same error this many times in a row: … | 1: dot/hands-wiring.js:140 | yes | :234 | (internal: DESIGN.md) | — | — | — | keep: settings page |
| `sameErrorStop` | `6` | … this many: the code ends the thing as failed (same-error); 0 … | 2: dot/hands-wiring.js:134 dot/hands-wiring.js:142 | yes | :234 | (internal: DESIGN.md) | — | — | — | keep: settings page |
| `sayLines` | `12` | — | 1: dot/voice.js:136 | — | — | — | — | — | — | **const (safe)**: lines of dialogue shown to the say call; documented nowhere |
| `sayPast` | `4` | … and how many exchanges of long ago on the same kind … | 1: dot/voice.js:150 | yes | :233 | (internal: DESIGN.md) | — | — | — | keep: settings page |
| `sayPastWaitMs` | `1500` | — | 1: dot/voice.js:153 | yes | :233 | (internal: DESIGN.md) | — | — | — | keep: settings page |
| `reachUnansweredMs` | `2 * 3600000` | She wrote to him unasked and he has not answered for this … | 1: dot/voice.js:51 | — | :224 | (internal: DESIGN.md) | — | — | scripts/prompts.mjs:105 | keep (doc only): internal timer; SETTINGS.md:62,224; prompt-page note scripts/prompts.mjs:105 |
| `interludeQueueMax` | `3` | queued past this, the oldest is dropped | 1: dot/arrive.js:419 | — | :246 | — | — | — | — | keep (doc only): internal limit; SETTINGS.md:246 |
| `interludeTaskTtlMs` | `1800000` | not started within this long: given up ('expired') | 3: dot/arrive.js:413 dot/core.js:436 interlude/core.js:248 (dshDot().taskTtlMs, exported at core.js:436) | — | :247 | — | — | — | — | keep (doc only): internal limit; SETTINGS.md:247; also handed to interlude as dshDot().taskTtlMs |
| `howto` | `true` | The know-how book (howto.js): each thing's steps per place (an app, the … | 2: dot/hands-wiring.js:78 dot/hands-wiring.js:168 | yes | :228 | prompts.md:44,55 | — | — | scripts/prompts.mjs:74 scripts/prompts.mjs:75 scripts/prompts.mjs:124 scripts/prompts.mjs:125 | keep: settings page; feature switch |
| `howtoMinSteps` | `12` | — | 1: dot/hands-wiring.js:96 | — | :228 | (internal: DESIGN.md) | — | seam: 3 at hands-core.test.js:437,974 | scripts/prompts.mjs:124 | keep (doc only): internal threshold; SETTINGS.md:228; prompt-page note scripts/prompts.mjs:124 |
| `howtoMaxChars` | `800` | — | 2: dot/hands-wiring.js:96 dot/hands-wiring.js:188 | — | :228 | — | — | — | scripts/prompts.mjs:124 | keep (doc only): internal limit; SETTINGS.md:228; prompt-page note scripts/prompts.mjs:124 |
| `nightcheck` | `true` | when she falls asleep her notes are held against the records and … | 1: dot/hands-wiring.js:251 | — | :227 | (internal: DESIGN.md) | — | — | — | keep: kill-switch for automatic rewriting of her notes; SETTINGS.md:227 |
| `promptsPort` | `7870` | /dot prompts: the prompt and persona editor page (scripts/prompts.mjs) on 127.0.0.1 | 1: dot/core.js:399 | — | :236 | prompts.md:17 | — | seam: a free port at prompts-page.test.js:23 | — | keep: local port (conflict escape); SETTINGS.md:236, prompts.md |
| `turnStallMs` | `300000` | Liveness: a turn with no session event for turnStallMs is stalled (he … | 4: dot/status.js:120 dot/turns.js:233 dot/turns.js:246 dot/turns.js:249 | — | :248 | (internal: DESIGN.md) | — | only the default (turn-watch.test.js:10) | settings-schema.js:88 (label of llm.maxBackgroundWaitSeconds) | keep (doc only): internal timer; SETTINGS.md:248,263 and settings-page label of llm.maxBackgroundWaitSeconds |
| `ownerLostMs` | `45000` | His words were handed to her conversation and no turn of hers … | 3: dot/turns.js:78 dot/turns.js:84 dot/turns.js:88 | — | :249 | (internal: DESIGN.md) | — | seam: 40 at hands-core.test.js:596 | scripts/prompts.mjs:117 | keep (doc only): internal timer; SETTINGS.md:249; prompt-page note scripts/prompts.mjs:117 |
| `failureNoticeMs` | `600000` | He is told of a turn that failed at most once in … | 1: dot/turns.js:71 | — | :250 | (internal: DESIGN.md) | — | seam: 0 at hands-core.test.js:596,942,1020 | scripts/prompts.mjs:115 scripts/prompts.mjs:117 | keep (doc only): internal rate limit; SETTINGS.md:70,250 |
| `thingCostCap` | `1000000` | What one thing of her hands may cost before it stops and … | 2: dot/hands-wiring.js:328 dot/status.js:126 | yes | :229 | (internal: DESIGN.md, ROADMAP.md) | — | real: 1000 at hands-core.test.js:1039 | — | keep: settings page; spending cap |
| `replayKeep` | `0` | Her conversation's model requests kept as sent, the newest this many, for … | 2: dot/core.js:333 dot/status.js:103 | yes | :235 | (internal: DESIGN.md) | — | real: 1/2/3 at dot.test.js:906,930,969 | dot/command.js:30 dot/replay.js:99 | keep: settings page; opt-in diagnostics |

### interlude — `src/interlude/core.js` (16 keys)

| key | default | gist of its comment | reads | page | SETTINGS.md | other docs | patch | tests | told | class: reason |
|---|---|---|---|---|---|---|---|---|---|---|
| `home` | `''` | default ~/dot; the interlude files live in <home>/interlude | 1: interlude/core.js:173 | — | :210 | interlude.md:35,36 | :331 | seam: temp homes | — | keep: her home; SETTINGS.md + cordis.patch.yml |
| `scope` | `'home+im'` | which sessions are acts: 'home' (cwd inside home), 'im' (opened from an … | 5: interlude/core.js:217 interlude/core.js:218 interlude/core.js:237 interlude/core.js:424 interlude/core.js:495 | — | — | interlude.md:36 | — | — | — | keep: deployment choice when interlude runs without dot (interlude.md:36) |
| `canon` | `null` | a storyDefaults object used until a preset is imported ({ characterName, characterProfile, … | 1: interlude/core.js:181 | — | — | interlude.md:37 (internal: INTERLUDE-DESIGN.md) | — | real: interlude.test.js:317 | interlude/core.js:491 (/interlude canon: "set config.canon") | keep: a persona given in config before any preset (interlude.md:37) |
| `presetHub` | `'https://typ0.space'` | community preset hub (HDS-Interlude's persona format); /interlude preset <share code> imports from … | 2: interlude/core.js:474 interlude/core.js:509 | — | :214 | interlude.md:38 | — | — | — | keep: community preset hub URL; SETTINGS.md:214 |
| `trimSections` | `['harness:identity', 'depl…` | System-prompt sections dropped for the character's sessions so the Canon opens the … | 1: interlude/core.js:444 | — | — | interlude.md:13,39 | — | — | — | keep (doc only): internal list of host prompt sections dropped; interlude.md:39 |
| `canonOnly` | `false` | true: keep only the Canon, dot's rules and MCP (VM) sections | 1: interlude/core.js:444 | — | — | interlude.md:40 | — | real: true at interlude.test.js:166 | — | keep (doc only): internal prompt-shaping switch; interlude.md:40 |
| `voice` | `false` | A line or two on how she talks, after everything else in … | 1: interlude/core.js:457 | — | — | interlude.md:15,41 prompts.md:30 (internal: DESIGN.md) | — | real: true at interlude.test.js:310,317 | scripts/prompts.mjs:86 scripts/prompts.mjs:87 scripts/prompts.mjs:147 scripts/prompts.mjs:173 | keep (doc only): switch, default off; interlude.md:41, prompt-page notes scripts/prompts.mjs:86,87 |
| `identityFile` | `''` | optional extra Canon text file; not read unless set | 1: interlude/core.js:184 | — | — | interlude.md:42 (internal: INTERLUDE-DESIGN.md) | — | — | — | keep (doc only): extra Canon text file; interlude.md:42 |
| `idleMinutes` | `30` | her own time comes this long after his last word, or after … | 3: interlude/core.js:380 interlude/core.js:391 interlude/core.js:405 | — | :211 | interlude.md:17,43 (internal: DESIGN.md, INTERLUDE-DESIGN.md, ROADMAP.md) | — | real: 0 at interlude.test.js:79, 10 at wake.test.js:109 | scripts/prompts.mjs:113 | keep: SETTINGS.md:68,211 |
| `maxTokens` | `16384` | DeepSeek's reasoning shares this budget with the reply (the weekly review). | 0: — | — | — | interlude.md:47 | — | — | — | **dead**: never read; interlude.md:47 says "不再读取" |
| `price` | `null` | His own price, yuan per million tokens ({ in, cached, out }), … | 4: interlude/core.js:172 interlude/core.js:271 interlude/core.js:530 dot/core.js:233 (sectionOf('interlude').price) | — | :212 | interlude.md:18,46 (internal: DESIGN.md) | — | real: interlude.test.js:209 | price.js:57 price.js:108 price.js:170 price.js:172 | keep: his own price table; SETTINGS.md:202,212; also read by dot (core.js:233) |
| `freeTimesPerDay` | `2` | at most this many a day; 0 = off; needs dsh-dot | 5: interlude/core.js:265 interlude/core.js:379 interlude/core.js:386 interlude/core.js:497 interlude/core.js:532 | — | :213 | interlude.md:17,44 (internal: DESIGN.md) | — | real: wake.test.js:136,168,191,220 | scripts/prompts.mjs:113 | keep: SETTINGS.md; 0 = off |
| `freeTokenCap` | `100000` | per free time; past 80% she is told to wrap up, at … | 2: interlude/core.js:264 interlude/core.js:266 | — | :213 | interlude.md:45 (internal: DESIGN.md) | — | real: interlude.test.js:238,276 | — | keep: SETTINGS.md; spending cap |
| `freeDailyTokens` | `200000` | all free time in a day | 3: interlude/core.js:257 interlude/core.js:497 interlude/core.js:532 | — | :213 | interlude.md:45 (internal: DESIGN.md) | — | real: interlude.test.js:238, wake.test.js:191 | — | keep: SETTINGS.md; spending cap |
| `imBot` | `''` | — | 0: — | — | — | interlude.md:47 | — | — | — | **dead**: never read; interlude.md:47 says "不再读取" |
| `imTarget` | `''` | — | 0: — | — | — | interlude.md:47 | — | — | — | **dead**: never read; interlude.md:47 says "不再读取" |

### memory — `src/memory/memory.js` (39 keys)

| key | default | gist of its comment | reads | page | SETTINGS.md | other docs | patch | tests | told | class: reason |
|---|---|---|---|---|---|---|---|---|---|---|
| `home` | `''` | — | 1: memory/memory.js:310 | — | :168 | — | :322 | seam: temp homes | — | keep: her home; SETTINGS.md + cordis.patch.yml |
| `handoffTokens` | `200000` | her conversation is handed over to a fresh session past this (her … | 3: memory/memory.js:746 memory/memory.js:968 memory/memory.js:993 | — | :169 | memory.md:116,149 (internal: DESIGN.md) | (comment :326) | real: 60000/100000 at hands-core.test.js:921, memory.test.js:415,446,463 | — | keep: cost/context trade-off told to users: SETTINGS.md:69,169 |
| `minTokensBetweenHandoffs` | `20000` | — | 1: memory/memory.js:746 | — | — | memory.md:149 | — | seam: 1000 at hands-core.test.js:921, memory.test.js:415,446,463 (7 sites, 3 files) | — | **const (seam)**: internal hysteresis; only the memory.md:149 config dump |
| `consolidateEveryLines` | `120` | transcript lines since the last consolidation that trigger one (also: before the … | 5: memory/memory.js:558 memory/memory.js:559 memory/memory.js:754 memory/memory.js:966 memory/memory.js:993 | — | :170 | memory.md:104,149 | — | seam: 1000 in 32 sites / 4 files (memory.test.js:218 …) | — | keep (doc only): internal trigger; SETTINGS.md:170 |
| `chunkLines` | `160` | at most this many lines per consolidation call (above the trigger, so … | 1: memory/memory.js:544 | — | — | memory.md:104,149 | — | seam: 40 at memory.test.js:882 | — | **const (seam)**: internal batch size; memory.md:104,149 only |
| `minChunkLines` | `10` | after failed calls the chunk is halved, down to this | 1: memory/memory.js:544 | — | — | memory.md:106,149 | — | seam: 5 at memory.test.js:882 | — | **const (seam)**: internal floor; memory.md:149 only |
| `handoffTailLines` | `12` | the last lines of the conversation carried verbatim into the new session | 1: memory/memory.js:700 | — | — | memory.md:149 | — | — | — | **const (safe)**: internal count; memory.md:149 only |
| `inputChars` | `40000` | transcript characters one consolidation call reads; a larger backlog is read in … | 2: memory/memory.js:553 memory/memory.js:619 | — | — | memory.md:78,104 | — | seam: 200 at memory.test.js:1120 | — | **const (seam)**: internal batch size; memory.md:78,104,149 only |
| `maxTokens` | `16384` | — | 1: memory/memory.js:518 | — | — | memory.md:149 | — | — | — | **const (safe)**: output cap of consolidation; memory.md:149 only |
| `limits` | `DEFAULT_LIMITS` | limits.open is how much of 还没了的事 is shown each turn, not how … | 19: memory/memory.js:307 memory/memory.js:338 memory/memory.js:354 memory/memory.js:355 memory/memory.js:356 memory/memory.js:573 memory/memory.js:582 memory/memory.js:623 memory/memory.js:650 memory/memory.js:660 memory/memory.js:786 memory/memory.js:819 memory/memory.js:832 memory/memory.js:833 memory/memory.js:838 memory/memory.js:962 memory/memory.js:963 memory/memory.js:964 memory/memory.js:992 | — | :171 | — | — | real: memory.test.js:218,975 | — | keep: sizes of her notes told to users: SETTINGS.md:171 |
| `openKeepDaysAfterDue` | `3` | an item with a due date goes this many days after it | 1: memory/memory.js:308 | — | :172 | memory.md:65,149 | — | — | — | keep (doc only): internal expiry; SETTINGS.md:172 |
| `openKeepDaysIdle` | `14` | an item without one goes after this many days untouched (added, replaced, … | 1: memory/memory.js:308 | — | :173 | memory.md:65,149 | — | — | — | keep (doc only): internal expiry; SETTINGS.md:173 |
| `coexist` | `'auto'` | Living next to another memory plugin. full: everything on. people-only: keep people, … | 2: memory/memory.js:320 memory/memory.js:321 | — | :174 | memory.md:149,157 | :324 | real: 'full' at memory.test.js:698 | — | keep: deployment choice next to other memory plugins; SETTINGS.md + cordis.patch.yml:324 |
| `otherMemoryServices` | `['hermesMemory', 'autoMemo…` | Names other memory plugins provide. A bare 'memory' is deliberately not here: … | 1: memory/memory.js:322 | — | — | memory.md:149,157 | — | — | — | keep (doc only): extension list ("add names as you meet them"); memory.md:149,157 |
| `recallBackend` | `'local'` | local (on this machine, no key) \| siliconflow \| dashscope \| off | 2: memory/recall.js:403 memory/recall.js:404 | — | :175 | memory.md:153 | — | real: recall.test.js:401 | — | keep: SETTINGS.md + /dot memory recall backend |
| `recallModel` | `''` | embedding model; '' = the backend's own (local Xenova/multilingual-e5-small · siliconflow BAAI/bge-m3 … | 1: memory/recall.js:405 | — | :176 | memory.md:153 | — | real: recall.test.js:247,288 | — | keep: SETTINGS.md + /dot memory recall model |
| `recallRerankModel` | `''` | '' or 'none' = no reranker (the default); a name turns one … | 1: memory/recall.js:406 | — | :177 | memory.md:153 | — | real: recall.test.js:351,496 | — | keep: SETTINGS.md + /dot memory recall rerank |
| `recallMirror` | `''` | where local models download from; '' = $HF_ENDPOINT, else https://hf-mirror.com | 1: memory/recall.js:408 | — | :184 | memory.md:47,153 | — | — | — | keep: download mirror: deployment choice; SETTINGS.md:184 |
| `recallInstall` | `true` | install @huggingface/transformers into $DSH_HOME/dsh-dot-recall on first use (300–480 MB; not a package … | 1: memory/recall.js:427 | — | — | memory.md:153 | — | real: false at recall.test.js:351 | — | keep: deployment choice (300–480 MB install); memory.md:153 |
| `recallTransformersVersion` | `'4.3.2'` | — | 1: memory/recall.js:427 | — | — | memory.md:153 | — | — | — | **const (safe)**: pinned dependency version; memory.md:153 only |
| `recallCandidates` | `20` | turns each channel (vector, BM25) hands to the reranker, when one is … | 1: memory/recall.js:523 | — | :180 | memory.md:37,153 | — | real: 5 at recall.test.js:454 | — | keep (doc only): retrieval tuning; SETTINGS.md:180 |
| `recallTopK` | `30` | at most this many turns found per wake — fewer when fewer … | 2: memory/recall.js:524 memory/recall.js:631 | — | :178 | memory.md:37,153 | — | real: 2/8/5 at recall.test.js:131,150,351 | — | keep (doc only): retrieval tuning; SETTINGS.md:178 |
| `recallMaxTokens` | `1500` | …and at most this many tokens of them (the weakest are dropped … | 2: memory/recall.js:581 memory/recall.js:631 | — | :178 | memory.md:38,153 (internal: MEMORY-ROOT-CAUSES.md) | — | real: 40/50 at recall.test.js:158,496 | — | keep (doc only): retrieval budget; SETTINGS.md:178 |
| `recallRecentTurns` | `20` | the last turns before her window are a ranked list of their … | 1: memory/recall.js:562 | — | :179 | memory.md:36,153 | — | real: 0/3 at recall.test.js:50,532 | — | keep (doc only): retrieval tuning; SETTINGS.md:179 |
| `recallNeighbors` | `1` | budget left over goes to the turns this close before and after … | 1: memory/recall.js:595 | — | :179 | memory.md:38,153 | — | real: 0 at recall.test.js:50 | — | keep (doc only): retrieval tuning; SETTINGS.md:179 |
| `recallRerankMin` | `0` | a reranked turn needs at least this score (0–1); 0 = the … | 1: memory/recall.js:554 | — | :181 | memory.md:37,153 (internal: DESIGN.md) | — | real: 0.2/0.99 at recall.test.js:471,479 | — | keep (doc only): retrieval tuning; SETTINGS.md:181 |
| `recallMinQueryLength` | `4` | a waking message with fewer distinct content tokens (CJK characters, other words) … | 1: memory/recall.js:515 | — | :182 | memory.md:35,153 (internal: DESIGN.md) | — | seam: 0 at memory.test.js:392,793,1277, recall.test.js:50 | — | keep (doc only): retrieval tuning; SETTINGS.md:182 |
| `recallContrast` | `0.35` | Without a reranker (none set, or still downloading): a hit must stand … | 1: memory/recall.js:487 | — | :182 | memory.md:36,153 | — | seam: 0 at recall.test.js:50 | — | keep (doc only): retrieval tuning; SETTINGS.md:182 |
| `recallMinScore` | `0` | optional absolute cosine floor, without a reranker; 0 = none | 1: memory/recall.js:560 | — | :182 | memory.md:153 | — | real: 0.45 at recall.test.js:351 | — | keep (doc only): retrieval tuning; SETTINGS.md:182 |
| `recallLexical` | `true` | the BM25 channel (characters + character bigrams); false = vectors only | 1: memory/recall.js:525 | — | :183 | memory.md:153 | — | real: false at recall.test.js:462 | — | keep (doc only): BM25 channel switch; SETTINGS.md:183 |
| `recallWindowTurns` | `0` | 0: skip her whole current session (dsh keeps it in the window); … | 1: memory/recall.js:522 | — | — | memory.md:153 | — | real: 1 at recall.test.js:150 | — | **const (seam)**: "for hosts that show a window" — dsh keeps her session in the window, so always 0 here; memory.md:153 only |
| `recallChunkChars` | `1200` | one turn's text is clipped to this before embedding | 2: memory/recall.js:467 memory/recall.js:572 | — | — | memory.md:153 | — | tests pass only the default (recall.test.js:351,454,496,519) and scripts/prompts.mjs:62 does too | — | **const (safe)**: embedding clip length; memory.md:153 only |
| `recallWaitMs` | `3000` | prompt assembly waits this long for a query still running, then goes … | 1: memory/memory.js:801 | — | — | memory.md:153 (internal: DESIGN.md) | — | seam: 1000 at recall.test.js:413 | — | **const (seam)**: prompt-assembly wait; memory.md:153 only |
| `facts` | `true` | Facts (facts.js): a sentence per thing worth keeping, written when records are … | 2: memory/facts.js:88 memory/memory.js:306 | — | :185 | memory.md:90,92 prompts.md:27,53 (internal: MEMORY-ROOT-CAUSES.md) | — | — | scripts/prompts.mjs:131 scripts/prompts.mjs:132 | keep: feature switch; SETTINGS.md:185 (+ DSH_DOT_FACTS=off) |
| `factsShown` | `60` | the pick call reads this many, the best by the fused lists | 1: memory/facts.js:169 | — | :186 | memory.md:92,151 | — | only the default (facts.test.js:42) | — | keep (doc only): internal tuning; SETTINGS.md:186 |
| `factsPicked` | `6` | at most this many lines reach her prompt | 1: memory/facts.js:175 | — | :186 | memory.md:92,151 | — | only the default (facts.test.js:42) | — | keep (doc only): internal tuning; SETTINGS.md:186 |
| `factsWaitMs` | `8000` | prompt assembly waits this long for the pick, then goes on without … | 1: memory/memory.js:802 | — | :186 | memory.md:92,151 | — | — | — | keep (doc only): internal wait; SETTINGS.md:186 |
| `recallSiliconflowUrl` | `'https://api.siliconflow.c…` | — | 1: memory/recall.js:424 | — | — | memory.md:153 | — | — | — | keep: endpoint override (deployment: region/endpoint); memory.md:153 |
| `recallDashscopeUrl` | `'https://dashscope.aliyunc…` | a workspace host (https://<ws>.cn-beijing.maas.aliyuncs.com) works too | 1: memory/recall.js:424 | — | — | memory.md:153 | — | — | — | keep: endpoint override (a workspace host works too); memory.md:153 |

### phone — `src/phone/phone.js` (45 keys)

| key | default | gist of its comment | reads | page | SETTINGS.md | other docs | patch | tests | told | class: reason |
|---|---|---|---|---|---|---|---|---|---|---|
| `home` | `''` | where the SDK pieces and the AVD live; default $DSH_HOME/phone | 1: phone/phone.js:412 | — | — | phone.md:25 | — | — | — | keep: where SDK and AVD live (disk choice); phone.md:25 |
| `api` | `35` | Android API level of the system image (35 = Android 15) | 9: phone/phone.js:420 phone/phone.js:430 phone/phone.js:449 phone/phone.js:618 phone/phone.js:668 phone/phone.js:669 phone/phone.js:843 phone/phone.js:1109 phone/phone.js:667 (avdConfig({...cfg})) | — | :104 | phone.md:26 | — | unit tests of resolveDownloads/avdConfig (phone.test.js:62…) | — | keep: system image; SETTINGS.md:104 (create-time) |
| `tag` | `'google_apis'` | system image flavour; google_apis has no Play Store (fewer checks, sideload apks) | 4: phone/phone.js:420 phone/phone.js:617 phone/phone.js:618 phone/phone.js:667 (avdConfig({...cfg})) | — | — | phone.md:26 | — | unit tests pass the default | — | keep (doc only): system image flavour; phone.md:26 |
| `abi` | `''` | arm64-v8a \| x86_64; default follows the host CPU | 2: phone/phone.js:414 phone/phone.js:667 (avdConfig({...cfg, abi})) | — | :104 | phone.md:26 | — | unit tests (phone.test.js:62–72) | — | keep: host-CPU image; SETTINGS.md:104 |
| `avd` | `'dot'` | AVD name; also the phone's name | 16: phone/phone.js:430 phone/phone.js:448 phone/phone.js:587 phone/phone.js:657 phone/phone.js:662 phone/phone.js:663 phone/phone.js:668 phone/phone.js:669 phone/phone.js:763 phone/phone.js:797 phone/phone.js:803 phone/phone.js:929 phone/phone.js:930 phone/phone.js:933 phone/phone.js:949 phone/phone.js:667 (avdConfig({...cfg})) | — | — | phone.md:27 | — | unit test 'a' at phone.test.js:486,499 | — | keep (doc only): AVD name; phone.md:27 |
| `device` | `'pixel_6'` | hw.device.name | 1: phone/phone.js:667 → avdConfig destructuring at phone.js:179, used phone.js:185 | — | :103 | phone.md:11,27 prompts.md:12,22 (internal: DESIGN.md) | — | — | scripts/prompts.mjs:72 | keep: device profile; SETTINGS.md:52,103 |
| `ramMb` | `3072` | — | 2: phone/phone.js:452 phone/phone.js:667 → phone.js:187 (avdConfig) | yes | :102 | phone.md:28 | — | unit test 2048 at phone.test.js:486 | doctor.js:89 doctor.js:182 | keep: settings page |
| `dataGb` | `16` | her storage (/data), fixed when the phone is created: /phone accept <GB> … | 6: phone/phone.js:405 phone/phone.js:589 phone/phone.js:597 phone/phone.js:610 phone/phone.js:933 phone/phone.js:667 → phone.js:187 (avdConfig) | yes | :101 | phone.md:28 | — | — | doctor.js:180 | keep: settings page |
| `port` | `5554` | console port; the adb serial is emulator-<port> | 3: phone/phone.js:425 phone/phone.js:764 phone/phone.js:794 | yes | — | phone.md:9,29 | — | — | doctor.js:140 | keep: settings page |
| `window` | `false` | false = headless: she is watched on the dot page / the … | 4: phone/phone.js:449 phone/phone.js:803 phone/phone.js:843 phone/phone.js:1109 | yes | :107 | phone.md:30 | :303 | — | — | keep: settings page; cordis.patch.yml:303 |
| `power` | `true` | the power switch (the dot page, /phone on\|off): false = shut down, … | 1: phone/phone.js:677 | — | :108 | phone.md:31 | — | real: phone.test.js:646 | — | keep: power switch written by /phone on\|off and the page toggle; SETTINGS.md:108 |
| `gpu` | `''` | '' = per platform: Windows swiftshader_indirect (host GPU crashed the emulator there: … | 2: phone/phone.js:452 phone/phone.js:803 | yes | :109 | DOT-PAGE.md:59 phone.md:35 (internal: DESIGN.md) | — | — | doctor.js:194 | keep: settings page; doctor fix phone-gpu-software |
| `connectivityCheck` | `'cn'` | Android's "is there internet" probe: 'cn' (reachable in mainland China), 'google' (stock), … | 1: phone/phone.js:721 | yes | :110 | DOT-PAGE.md:60 (internal: DESIGN.md) | — | — | — | keep: settings page; doctor fix |
| `dnsServer` | `''` | '' = the emulator picks the host's DNS; e.g. '223.5.5.5' (a network … | 1: phone/phone.js:803 | yes | :111 | DOT-PAGE.md:61 (internal: DESIGN.md) | — | — | — | keep: settings page |
| `proxy` | `''` | '' = none; 'system' = the host's system proxy; or 'http://host:port' — … | 1: phone/phone.js:803 | yes | :112 | DOT-PAGE.md:62 (internal: DESIGN.md) | — | — | — | keep: settings page |
| `quickBoot` | `false` | Quick Boot snapshots (save on exit, load on start); off = cold … | 1: phone/phone.js:803 | yes | :114 | (internal: DESIGN.md) | — | real: true at phone.test.js:210 | — | keep: settings page |
| `adbPort` | `5137` | her own adb server port (ANDROID_ADB_SERVER_PORT), away from other adbs on 5037; … | 2: phone/phone.js:452 phone/phone.js:674 | yes | :115 | — | — | real: 0 at phone.test.js:210 | doctor.js:133 doctor.js:135 | keep: settings page; doctor fix |
| `locale` | `'zh-CN'` | the phone's language (emulator -change-locale) | 1: phone/phone.js:803 | yes | :105 | phone.md:37 | — | — | — | keep: settings page |
| `timezone` | `'Asia/Shanghai'` | — | 1: phone/phone.js:803 | yes | :105 | phone.md:37 | — | — | — | keep: settings page |
| `number` | `''` | her phone number for registering and logging into apps ('' = none); … | 8: phone/phone.js:407 phone/phone.js:408 phone/phone.js:600 phone/phone.js:601 phone/phone.js:602 phone/phone.js:1002 phone/phone.js:1095 phone/phone.js:1109 | yes | :106 | phone.md:38,59 | — | — | — | keep: settings page; /phone number |
| `installers` | `['com.android.chrome', 'co…` | Apps she installs herself, the way a person does: her browser may … | 1: phone/phone.js:712 | — | — | phone.md:39,53 | — | — | — | keep (doc only): internal package list; phone.md:39 |
| `keepAppsAlive` | `true` | no doze / standby / freezer for her apps, so chat apps … | 3: phone/phone.js:716 phone/phone.js:722 phone/phone.js:1116 | yes | :119 | phone.md:36 | — | seam: false at shutdown.test.js:33 | — | keep: settings page |
| `keepAliveEveryMinutes` | `10` | re-apply for apps installed since boot | 1: phone/phone.js:1116 | — | — | phone.md:36 | — | — | — | keep (doc only): internal interval; phone.md:36 |
| `acceptLicense` | `false` | Android SDK license (https://developer.android.com/studio/terms); /phone accept also sets it | 5: phone/phone.js:403 phone/phone.js:603 phone/phone.js:609 phone/phone.js:785 phone/phone.js:1109 | — | — | phone.md:40 | :304 | seam: true at shutdown.test.js:33 | — | keep: SDK licence; /phone accept; cordis.patch.yml:304 |
| `channel` | `'stable'` | emulator release channel | 1: phone/phone.js:618 | — | — | phone.md:41 | — | — | — | keep (doc only): emulator release channel; phone.md:41 |
| `bootTimeoutMs` | `600_000` | a failure after 10 min; past bootSlowMs /phone says it is a … | 2: phone/phone.js:691 phone/phone.js:705 | yes | :113 | DOT-PAGE.md:64 phone.md:42 | — | seam: 2000 at phone.test.js:135, 5000 at shutdown.test.js:33 | — | keep: settings page |
| `bootSlowMs` | `300_000` | — | 1: phone/phone.js:700 | — | :113 | phone.md:42 | — | — | — | keep (doc only): internal threshold; SETTINGS.md:113 |
| `restartDelayMs` | `10_000` | relaunch the emulator this long after it exits by itself | 4: phone/phone.js:833 phone/phone.js:834 phone/phone.js:874 phone/phone.js:876 | — | — | phone.md:9,42 | — | seam: 10 at phone.test.js:135 | — | keep (doc only): internal delay; phone.md:42 |
| `aliveEveryMs` | `15_000` | once ready, adb is asked this often whether the emulator still answers; … | 1: phone/phone.js:877 | — | — | phone.md:90 | — | seam: 20 at phone.test.js:135 | — | keep (doc only): internal interval; phone.md:90 (prose) |
| `liveView` | `true` | the live view page (screen + tap/swipe/type) at /dsh-dot/phone/ on dsh's own … | 2: phone/phone.js:433 phone/phone.js:947 | — | — | phone.md:32 | — | seam: false at shutdown.test.js:33 | — | keep: feature switch; phone.md:32 |
| `liveStream` | `true` | the live view takes the phone's own screen stream (smooth) when it … | 1: phone/phone.js:949 | — | — | phone.md:33 (internal: DESIGN.md) | — | — | — | keep (doc only): fallback switch (screencaps only); phone.md:33 |
| `publicUrl` | `''` | the public origin of THIS dsh (your own exposure, e.g. tailscale serve … | 1: phone/phone.js:433 | yes | :120 | phone.md:14,34 | :307 | — | — | keep: settings page; cordis.patch.yml:307 |
| `notifications` | `true` | watch the shade at all | 1: phone/phone.js:842 | — | — | phone.md:19,43 | — | seam: false at shutdown.test.js:33 | — | keep: kill-switch; phone.md:43 |
| `notifyPollMs` | `4000` | reconcile snapshot interval (events trigger immediate reads); 0 = events only | 1: phone/phone.js:572 | — | — | phone.md:13,44 | — | — | — | keep (doc only): internal interval; phone.md:44 |
| `notifyApps` | `[]` | [] = every app she installs, now or later, until muted | 1: phone/phone.js:551 | — | — | phone.md:13,44 | — | — | — | keep (doc only): allow-list (default all); phone.md:44 |
| `notifyMuted` | `[]` | packages whose notifications never wake her (also /phone notify mute <pkg>, persisted) | 1: phone/phone.js:551 | — | :116 | phone.md:44 | — | — | — | keep: SETTINGS.md:116; /phone notify mute |
| `notifyCatchUpMs` | `12 * 3600_000` | at start, notifications that arrived while dsh was down (no older than … | 1: phone/phone.js:573 | — | :117 | — | — | — | — | keep (doc only): internal window; SETTINGS.md:117 |
| `screenAfter` | `true` | after a tap, swipe, launch, typing: what is on the screen now … | 1: phone/phone.js:973 | — | — | — | — | — | — | **const (safe)**: switch off "screen comes with the result"; documented nowhere |
| `screenAfterMs` | `700` | how long the screen is given to settle before it is read | 1: phone/phone.js:976 | — | — | — | — | — | — | **const (safe)**: settle delay before the screen read; documented nowhere |
| `leaseIdleMs` | `120_000` | no longer read: the phone's lease is dsh-dot's one lock a place … | 0: — | — | :118 | phone.md:16 (internal: DESIGN.md) | — | echo: phone.test.js:593 passes 700 to show it has no effect | — | **dead**: never read; its own comment (phone.js:82) and SETTINGS.md:118 say "no longer read" |
| `leaseWaitMs` | `60_000` | no longer read: nothing waits for the phone — a call while … | 0: — | — | :118 | phone.md:16 (internal: DESIGN.md) | — | echo: phone.test.js:593 passes 300 to show it has no effect | — | **dead**: never read; its own comment (phone.js:83) and SETTINGS.md:118 say "no longer read" |
| `mcp` | `true` | mount mobile-mcp as mcp__dot-phone__* | 1: phone/phone.js:733 | — | — | phone.md:45 | — | — | — | keep: mounts the phone tools at all; phone.md:45 |
| `toolCallTimeoutMs` | `60_000` | — | 1: phone/phone.js:744 | — | — | phone.md:45 | — | — | — | keep (doc only): internal timeout; phone.md:45 |
| `askTools` | `['mobile_install_app', 'mo…` | Gate: phone tools that are asked for approval (dsh-computer-style), and typed text … | 1: phone/phone.js:203 | — | — | phone.md:46 | — | real: phone.test.js:87 | — | keep: approval policy list; phone.md:46 |
| `sensitivePatterns` | `['password', '密码', '支付', '…` | — | 1: phone/phone.js:206 | — | — | phone.md:12,46 | — | real: phone.test.js:87 | — | keep: approval policy list; phone.md:46 |

### computer — `src/computer/vm.js` (19 keys)

| key | default | gist of its comment | reads | page | SETTINGS.md | other docs | patch | tests | told | class: reason |
|---|---|---|---|---|---|---|---|---|---|---|
| `backend` | `'auto'` | auto \| microsandbox \| docker | 1: computer/vm.js:143 | yes | :130 | computer.md:147 | :274 | — | — | keep: settings page; cordis.patch.yml:274 |
| `power` | `true` | The power switch (the dot page, /computer on\|off): false = her computer … | 1: computer/vm.js:253 | — | :131 | — | — | — | — | keep: power switch (/computer on\|off); SETTINGS.md:131 |
| `name` | `'dsh-computer'` | — | 4: computer/vm.js:237 computer/backends/docker.js:13 computer/backends/microsandbox.js:74 computer/backends/microsandbox.js:212 | — | — | — | — | — | — | **const (safe)**: VM/container name; documented nowhere as a key (docs hard-code 'dsh-computer' in maintenance commands, SETTINGS.md:57, computer.md) |
| `image` | `'enterprise-public-cn-beij…` | The same image, mirrored by its authors for mainland China (most users); … | 10: computer/vm.js:281 computer/backends/docker.js:25 computer/backends/docker.js:68 computer/backends/docker.js:69 computer/backends/docker.js:70 computer/backends/microsandbox.js:207 computer/backends/microsandbox.js:208 computer/backends/microsandbox.js:209 computer/backends/microsandbox.js:210 computer/backends/microsandbox.js:221 | yes | :132 | DOT-PAGE.md:65 computer.md:61,119 | :276 | — | — | keep: settings page; doctor fix; cordis.patch.yml:276 |
| `port` | `18080` | — | 6: computer/vm.js:154 computer/vm.js:223 computer/vm.js:241 computer/vm.js:320 computer/vm.js:342 computer/vm.js:380 | — | — | — | :275 | seam: real free ports in computer.test.js | — | keep: gateway port; env DSH_COMPUTER_PORT via cordis.patch.yml:275 (SETTINGS.md:136) |
| `user` | `'gem'` | — | 2: computer/vm.js:238 computer/backends/microsandbox.js:151 | — | — | — | — | — | — | **const (safe)**: the image's user; docker.js:20 and gate.vmHome already hard-code /home/gem, so another value cannot work |
| `memory` | `'4G'` | — | 3: computer/vm.js:281 computer/backends/microsandbox.js:151 computer/backends/microsandbox.js:213 | yes | :127 | USAGE.md:14 computer.md:140 memory.md:19,67 prompts.md:59 qq-bridge.md:39,40 (internal: ROADMAP.md) | — | — | doctor.js:89 doctor.js:182 | keep: settings page |
| `cpus` | `2` | — | 2: computer/backends/microsandbox.js:151 computer/backends/microsandbox.js:213 | yes | :127 | computer.md:140 | — | — | — | keep: settings page |
| `rootDisk` | `'16G'` | Her disk (the writable root layer), fixed when the computer is created: … | 2: computer/vm.js:281 computer/backends/microsandbox.js:214 | yes | :126 | computer.md:141 qq.md:138 | — | — | doctor.js:181 | keep: settings page |
| `mounts` | `[]` | — | 2: computer/vm.js:133 computer/vm.js:229 | — | :128 | computer.md:101,139 | :281 | real: computer.test.js:235,275 | — | keep: shared folders; SETTINGS.md:58,128; cordis.patch.yml:281 |
| `autoShare` | `false` | Share a folder with the VM because a command was run in … | 2: computer/vm.js:231 computer/vm.js:310 | yes | :129 | (internal: DESIGN.md) | — | — | — | keep: settings page; switch back to the old auto-share behaviour (comment vm.js:38: 'the old behaviour') |
| `readyTimeoutMs` | `240_000` | — | 1: computer/vm.js:162 | — | — | — | — | seam: 3000 at computer.test.js:168 | — | **const (seam)**: VM readiness timeout; documented nowhere |
| `publicUrl` | `''` | Public origin of *dsh itself* (your own exposure, e.g. tailscale serve → … | 1: computer/vm.js:245 | yes | :133 | computer.md:17,115 | :279 | — | — | keep: settings page; cordis.patch.yml:279 |
| `apiKey` | `''` | Gateway key handed to the VM as SANDBOX_API_KEY; '' = one generated … | 5: computer/vm.js:221 computer/backends/docker.js:14 computer/backends/docker.js:31 computer/backends/docker.js:33 computer/backends/microsandbox.js:103 | yes | — | computer.md:121,143 | — | seam: 'secret' at computer.test.js:235,275 | — | keep: settings page (secret) |
| `mcp` | `true` | Mount the VM's browser/desktop tools (mcp__dot-vm__*) through dsh-mcp-client with the key attached. | 1: computer/vm.js:352 | — | — | computer.md:144 | — | seam: false at computer.test.js:235,275 | — | keep: mounts the VM tools; computer.md:144 |
| `mcpToolCallTimeoutMs` | `120_000` | — | 1: computer/vm.js:358 | — | — | — | — | — | — | **const (safe)**: MCP call timeout; documented nowhere |
| `slim` | `true` | Turn off AIO services the agent does not use (Jupyter, code-server, Node … | 2: computer/backends/docker.js:14 computer/backends/microsandbox.js:103 | — | — | — | — | — | — | **const (safe)**: turns off unused AIO services; documented nowhere |
| `homeVolume` | `'dsh-computer-home'` | docker backend only | 1: computer/backends/docker.js:20 | — | — | — | — | — | — | **const (safe)**: docker backend volume name; documented nowhere |
| `shmSize` | `'2g'` | — | 1: computer/backends/docker.js:18 | — | — | — | — | — | — | **const (safe)**: docker backend --shm-size; documented nowhere |

### gate — `src/computer/gate.js` (10 keys)

| key | default | gist of its comment | reads | page | SETTINGS.md | other docs | patch | tests | told | class: reason |
|---|---|---|---|---|---|---|---|---|---|---|
| `mode` | `'risky'` | off: never ask · risky: ask for risky shell commands, destructive/sensitive file … | 5: computer/gate.js:276 computer/gate.js:297 computer/gate.js:299 computer/gate.js:305 computer/gate.js:374 | yes | :141 | DOT-PAGE.md:55 | :289 | real: 'off' at gate.test.js:66 | — | keep: settings page; cordis.patch.yml:289 (DSH_COMPUTER_GATE) |
| `shellTools` | `['bash', `${VM_TOOL_PREFIX…` | Tools whose arguments reach a shell in the VM. dsh's own bash … | 6: computer/gate.js:279 computer/gate.js:283 computer/gate.js:326 computer/gate.js:339 computer/gate.js:382 computer/gate.js:405 | — | — | (internal: DESIGN.md) | — | — | — | **const (safe)**: tool-name table; covered only by the '…' of computer.md:148 / SETTINGS.md:144; follows the VM's own tool names |
| `shellPatterns` | `[ String.raw`\bsudo\b`, St…` | Leaving the machine, fetching code to run, wrecking the disk. Destructive operations … | 1: computer/gate.js:266 | — | — | computer.md:148 (internal: DESIGN.md) | — | — | — | keep (doc only): security table users are told they may override (computer.md:148, SETTINGS.md:144) |
| `vmHome` | `'/home/gem'` | Her home in the VM: wiping all of it (her QQ login, … | 3: computer/gate.js:286 computer/gate.js:288 computer/gate.js:394 | — | — | computer.md:148 (internal: DESIGN.md) | — | — | — | keep (doc only): named as overridable (computer.md:148); in fact fixed by the image (see computer.user) |
| `fileTools` | `[`${VM_TOOL_PREFIX}sandbox…` | VM tools that read or write files directly (no shell): asked when … | 3: computer/gate.js:291 computer/gate.js:326 computer/gate.js:382 | — | — | computer.md:148 | — | — | — | keep (doc only): named as overridable (computer.md:148) |
| `destructivePatterns` | `[String.raw`"(operation\|a…` | — | 1: computer/gate.js:266 | — | — | — | — | — | — | **const (safe)**: security table; covered only by the '…' of computer.md:148 |
| `protectedPaths` | `[ String.raw`(^\|[\s"'=:/]…` | Locations in the VM whose mention in any argument of any VM … | 1: computer/gate.js:266 | — | — | computer.md:148 | — | — | — | keep (doc only): named as overridable (computer.md:148) |
| `sensitivePatterns` | `[ String.raw`pay\|checkout…` | — | 1: computer/gate.js:266 | — | — | — | — | — | — | **const (safe)**: security table; covered only by the '…' of computer.md:148 |
| `readOnlyTools` | `[ 'browser_get_info', 'bro…` | VM tools that only look: never gated in risky mode (the browser … | 3: computer/gate.js:297 computer/gate.js:326 computer/gate.js:382 | — | — | computer.md:148 | — | — | — | keep (doc only): named as overridable (computer.md:148) |
| `alwaysAskTools` | `['browser_evaluate', 'brow…` | VM tools that always ask in risky mode: arbitrary code in a … | 2: computer/gate.js:303 computer/gate.js:382 | — | — | computer.md:148 | — | — | — | keep (doc only): named as overridable (computer.md:148) |

### qq — `src/qq/qq.js` (24 keys)

| key | default | gist of its comment | reads | page | SETTINGS.md | other docs | patch | tests | told | class: reason |
|---|---|---|---|---|---|---|---|---|---|---|
| `backend` | `'napcat'` | 'napcat' (headless) \| 'snowluma' (hooks the QQ GUI on the VM desktop); … | 12: qq/qq.js:546 qq/qq.js:601 qq/qq.js:627 qq/qq.js:628 qq/qq.js:630 qq/qq.js:632 qq/qq.js:815 qq/qq.js:960 qq/qq.js:961 qq/qq.js:973 qq/qq.js:1418 qq/qq.js:1419 | yes | :150 | qq.md:114 | — | — | — | keep: settings page; /qq backend |
| `snowlumaVersion` | `''` | a SnowLuma release tag to pin; '' = latest | 2: qq/qq.js:547 qq/qq.js:714 | — | — | qq.md:74,115 | — | — | — | keep: pin a release (deployment); qq.md:115 |
| `snowlumaMcp` | `true` | backend snowluma: mount SnowLuma's MCP server (mcp__dot-qq__*, gated) once connected | 1: qq/qq.js:750 | — | — | qq.md:116 | — | — | — | keep (doc only): feature switch; qq.md:116 |
| `qq` | `''` | the account (QQ number) NapCat logs into — her small account, the … | 12: qq/qq.js:540 qq/qq.js:568 qq/qq.js:758 qq/qq.js:760 qq/qq.js:789 qq/qq.js:806 qq/qq.js:807 qq/qq.js:808 qq/qq.js:891 qq/qq.js:959 qq/qq.js:1318 qq/qq.js:1327 | yes | :151 | DOT-PAGE.md:55 USAGE.md:23 qq-bridge.md:70 qq.md:117 (internal: DESIGN.md, ROADMAP.md) | :337 | — | — | keep: settings page; /qq account; cordis.patch.yml:337 |
| `owner` | `''` | your QQ number: set it with /qq owner <number>. Your private messages … | 3: qq/qq.js:426 qq/qq.js:541 qq/qq.js:568 | yes | :151 | qq-bridge.md:53 qq.md:16,55 | — | — | — | keep: settings page; /qq owner |
| `wsPort` | `3001` | OneBot 11 WebSocket server port inside the VM (loopback only) | 7: qq/qq.js:542 qq/qq.js:601 qq/qq.js:753 qq/qq.js:759 qq/qq.js:904 qq/qq.js:927 qq/qq.js:931 | — | — | qq.md:90,119 | — | validation test only (qq.test.js:338) | — | keep (doc only): port inside the VM (loopback); qq.md:119 |
| `token` | `''` | OneBot access token; generated once and kept in $DSH_HOME/dsh-qq.json | 7: qq/qq.js:543 qq/qq.js:553 qq/qq.js:753 qq/qq.js:759 qq/qq.js:762 qq/qq.js:969 qq/qq.js:970 | hidden | — | DOT-PAGE.md:87 | — | — | — | keep: secret, generated once (hidden page entry) |
| `installer` | `'https://raw.githubusercon…` | — | 2: qq/qq.js:544 qq/qq.js:663 | — | — | — | — | — | — | **const (safe)**: NapCat installer URL; documented nowhere (githubProxy is the documented mirror knob) |
| `githubProxy` | `''` | mirror prefix for the installer's GitHub downloads, e.g. https://ghfast.top/ ; '' = … | 4: qq/qq.js:545 qq/qq.js:662 qq/qq.js:703 qq/qq.js:712 | yes | :152 | qq.md:125,143 | :338 | — | — | keep: settings page; cordis.patch.yml:338 |
| `autoStart` | `true` | start NapCat when the computer is ready and the account is set | 1: qq/qq.js:1327 | — | — | qq.md:126 | — | — | — | keep (doc only): switch; qq.md:126 |
| `groupPolicy` | `'mention'` | group messages that wake her: 'mention' (@her), 'all', 'none', 'score' (see below) | 4: qq/qq.js:1040 qq/qq.js:1399 qq/qq.js:1424 qq/qq.js:1425 | yes | :153 | qq.md:121 | — | real: 'score' at qq.test.js:258,371 | — | keep: settings page |
| `scoreThreshold` | `7` | groupPolicy 'score': a group message that does not @ her is rated … | 2: qq/qq.js:1159 qq/qq.js:1425 | yes | :154 | qq.md:121 | — | — | — | keep: settings page |
| `scoreModel` | `''` | — | 1: qq/qq.js:1145 | — | — | qq.md:121 | — | — | — | keep: model choice (a cheaper model); qq.md:121 |
| `scoreMaxPerMinute` | `6` | — | 1: qq/qq.js:1143 | — | — | qq.md:121 | — | — | — | keep (doc only): internal rate limit; qq.md:121 |
| `ignore` | `''` | Accounts she never answers (other bots: a qq-bridge bot found next to … | 3: qq/qq.js:548 qq/qq.js:550 qq/qq.js:552 | yes | :159 | qq-bridge.md:53,70 (internal: DESIGN.md) | — | — | compat/qq-bridge.js:318 | keep: settings page |
| `loopMax` | `4` | Two bots answering each other in a group never stop: when someone … | 2: qq/qq.js:549 qq/qq.js:1025 | yes | :160 | qq-bridge.md:54,70 (internal: DESIGN.md) | — | real: 2 at qq.test.js:693 | — | keep: settings page |
| `loopCooldownMinutes` | `10` | — | 2: qq/qq.js:549 qq/qq.js:1025 | yes | :161 | qq-bridge.md:54,70 (internal: DESIGN.md) | — | real: 1 at qq.test.js:693 | — | keep: settings page |
| `typingMsPerChar` | `60` | Each line of qq_send's text is its own bubble, sent after a … | 1: qq/qq.js:1290 | yes | :158 | qq.md:49 | — | seam: 0 at qq.test.js:57; real: 3 at qq.test.js:769 | — | keep: settings page |
| `selfSettleMs` | `1500` | a report of her own message is looked at this long after … | 1: qq/qq.js:592 | — | — | — | — | seam: 20 at qq.test.js:786 | — | **const (seam)**: internal settle delay; documented nowhere |
| `sendPolicy` | `'reply'` | qq_send approval: 'reply' (default) lets her write to the owner, and answer … | 4: qq/qq.js:426 qq/qq.js:1352 qq/qq.js:1358 qq/qq.js:1365 | yes | :155 | qq.md:104,122 | — | — | — | keep: settings page |
| `replyWindowMinutes` | `30` | — | 4: qq/qq.js:426 qq/qq.js:1352 qq/qq.js:1358 qq/qq.js:1365 | yes | :156 | qq.md:123 | — | — | — | keep: settings page |
| `imageSeeMax` | `4` | Pictures and stickers people send her (the owner and anyone whose message … | 3: qq/qq.js:1094 qq/qq.js:1098 qq/qq.js:1235 | yes | :157 | qq.md:52,124 | — | — | — | keep: settings page |
| `reconnectMs` | `5000` | — | 1: qq/qq.js:981 | — | — | — | — | — | — | **const (safe)**: WS reconnect delay; documented nowhere |
| `requestTimeoutMs` | `15000` | — | 1: qq/qq.js:1165 | — | — | — | — | — | — | **const (safe)**: OneBot request timeout; documented nowhere |

### compat — `src/compat/qq-bridge.js` (6 keys)

| key | default | gist of its comment | reads | page | SETTINGS.md | other docs | patch | tests | told | class: reason |
|---|---|---|---|---|---|---|---|---|---|---|
| `qqBridge` | `'auto'` | Looking for qq-bridge: 'auto' (on when its bundles are linked into ~/.dsh), … | 3: compat/qq-bridge.js:238 compat/qq-bridge.js:243 compat/qq-bridge.js:307 | yes | :275 | qq-bridge.md:9,63 | — | real: false/true at compat.test.js:186,189 | compat/qq-bridge.js:243 | keep: settings page |
| `qqBridgeRoot` | `''` | Where qq-bridge is checked out, when auto-detection cannot see it (the folder … | 1: compat/qq-bridge.js:242 | yes | :276 | qq-bridge.md:64 | — | real: compat.test.js:189 | compat/qq-bridge.js:243 | keep: settings page |
| `ownerDevices` | `true` | qq-bridge's owner private chat (its closed-agent mode): give it her phone and … | 1: compat/qq-bridge.js:261 (cfg passed to hiddenFor) → destructured :181, used :214 | yes | :277 | qq-bridge.md:40,65 | — | real: false at compat.test.js:124 | — | keep: settings page |
| `ownerComputer` | `'vm'` | Where a qq-bridge owner-chat command runs: 'vm' (her computer, in the VM's … | 1: compat/qq-bridge.js:260 | yes | :278 | qq-bridge.md:48,66 | — | real: 'host' at compat.test.js:211 | — | keep: settings page |
| `hideBridgeTools` | `true` | Hide qq-bridge's MCP tools (mcp__snowluma__*, mcp__snowluma-host__*, mcp__web-search-safe__*) from her sessions. | 1: compat/qq-bridge.js:261 (cfg passed to hiddenFor) → destructured :181, used :188 | yes | :279 | qq-bridge.md:38,67 | — | real: false at compat.test.js:117 | — | keep: settings page |
| `refreshMs` | `5000` | Reread qq-bridge's config.json / state/mode.json at most this often (ms). | 1: compat/qq-bridge.js:240 | — | :280 | qq-bridge.md:68 | — | seam: 0 at compat.test.js:143 (every harness) | — | keep (doc only): internal cache interval; SETTINGS.md:280, qq-bridge.md:68 |

### llm — `src/llm-gate.js` (6 keys)

| key | default | gist of its comment | reads | page | SETTINGS.md | other docs | patch | tests | told | class: reason |
|---|---|---|---|---|---|---|---|---|---|---|
| `backgroundRpm` | `20` | see DEFAULT_RPM_WHY; 0 = no pacing at all (the gate only counts) | 6: llm-gate.js:81 llm-gate.js:204 llm-gate.js:218 llm-gate.js:227 llm-gate.js:228 llm-gate.js:481 | yes | :261 | README.md:218 README.en.md:166 (internal: DESIGN.md) | — | real: llm-gate.test.js:85,94 | llm-gate.js:503 | keep: settings page; README |
| `foregroundQuietSeconds` | `15` | background waits this long after her conversation's last request ended | 1: llm-gate.js:82 | yes | :262 | — | — | real: 0 at llm-gate.test.js:85 | — | keep: settings page |
| `maxBackgroundWaitSeconds` | `180` | a background request never waits longer; capped at MAX_WAIT_CAP_SECONDS | 1: llm-gate.js:83 | yes | :263 | (internal: DESIGN.md) | — | real: 3600/270 at llm-gate.test.js:223–225 (cap) | — | keep: settings page |
| `holdRetries` | `true` | hold dsh's fast retry of a rate-limited request until the window has … | 3: llm-gate.js:84 llm-gate.js:305 llm-gate.js:481 | yes | :264 | (internal: DESIGN.md) | — | real: false at llm-gate.test.js:187,263 | — | keep: settings page |
| `retryHoldMaxSeconds` | `30` | …but never longer than this | 1: llm-gate.js:85 | — | :265 | — | — | — | settings-schema.js:89 (label of llm.holdRetries) | keep (doc only): internal cap; SETTINGS.md:265 and the holdRetries page label |
| `workEffort` | `'high'` | reasoning effort of her background work (see workEffort() below); '' = whatever … | 2: llm-gate.js:86 llm-gate.js:481 | yes | :260 | (internal: DESIGN.md) | — | real: '' / 'max' / 'low' at llm-gate.test.js:410–416 | llm-gate.js:133 | keep: settings page |

## Part A — lists by class

### Dead keys (5)

- `interlude.maxTokens` (src/interlude/core.js:62) — never read; interlude.md:47 says "不再读取"
- `interlude.imBot` (src/interlude/core.js:75) — never read; interlude.md:47 says "不再读取"
- `interlude.imTarget` (src/interlude/core.js:76) — never read; interlude.md:47 says "不再读取"
- `phone.leaseIdleMs` (src/phone/phone.js:82) — never read; its own comment (phone.js:82) and SETTINGS.md:118 say "no longer read" · tests: echo: phone.test.js:593 passes 700 to show it has no effect
- `phone.leaseWaitMs` (src/phone/phone.js:83) — never read; its own comment (phone.js:83) and SETTINGS.md:118 say "no longer read" · tests: echo: phone.test.js:593 passes 300 to show it has no effect

### Constant candidates, safe (no test sets them) (22)

- `dot.scope` (src/dot/core.js:59) — vestigial: only the substring 'im' is read (sessions.js:42 → IM-session tracking for memory handoff skip, core.js:484 → memory.js:675); 'home' no longer selects anything — dot's sessions are only the ones the plugin makes (sessions.js:54). Caveat: docs/qq-bridge.md:32 still tells users about `dot.scope: all`, an effect it no longer has
- `dot.gateScreenMs` (src/dot/core.js:65) — screen-freshness window before judging a tap; documented nowhere
- `dot.sayMaxTokens` (src/dot/core.js:110) — output cap of the say call; documented nowhere
- `dot.sayLines` (src/dot/core.js:114) — lines of dialogue shown to the say call; documented nowhere
- `memory.handoffTailLines` (src/memory/memory.js:55) — internal count; memory.md:149 only
- `memory.maxTokens` (src/memory/memory.js:57) — output cap of consolidation; memory.md:149 only
- `memory.recallTransformersVersion` (src/memory/memory.js:76) — pinned dependency version; memory.md:153 only
- `memory.recallChunkChars` (src/memory/memory.js:90) — embedding clip length; memory.md:153 only · tests: tests pass only the default (recall.test.js:351,454,496,519) and scripts/prompts.mjs:62 does too
- `phone.screenAfter` (src/phone/phone.js:80) — switch off "screen comes with the result"; documented nowhere
- `phone.screenAfterMs` (src/phone/phone.js:81) — settle delay before the screen read; documented nowhere
- `computer.name` (src/computer/vm.js:26) — VM/container name; documented nowhere as a key (docs hard-code 'dsh-computer' in maintenance commands, SETTINGS.md:57, computer.md)
- `computer.user` (src/computer/vm.js:30) — the image's user; docker.js:20 and gate.vmHome already hard-code /home/gem, so another value cannot work
- `computer.mcpToolCallTimeoutMs` (src/computer/vm.js:51) — MCP call timeout; documented nowhere
- `computer.slim` (src/computer/vm.js:53) — turns off unused AIO services; documented nowhere
- `computer.homeVolume` (src/computer/vm.js:55) — docker backend volume name; documented nowhere
- `computer.shmSize` (src/computer/vm.js:56) — docker backend --shm-size; documented nowhere
- `gate.shellTools` (src/computer/gate.js:32) — tool-name table; covered only by the '…' of computer.md:148 / SETTINGS.md:144; follows the VM's own tool names
- `gate.destructivePatterns` (src/computer/gate.js:46) — security table; covered only by the '…' of computer.md:148
- `gate.sensitivePatterns` (src/computer/gate.js:54) — security table; covered only by the '…' of computer.md:148
- `qq.installer` (src/qq/qq.js:38) — NapCat installer URL; documented nowhere (githubProxy is the documented mirror knob)
- `qq.reconnectMs` (src/qq/qq.js:73) — WS reconnect delay; documented nowhere
- `qq.requestTimeoutMs` (src/qq/qq.js:74) — OneBot request timeout; documented nowhere

### Constant candidates used as a test seam (need an injection point) (10)

- `dot.budgetPollSeconds` (src/dot/core.js:62) — dsh-budget poll interval; DESIGN.md only · tests: seam: 0 / 0.05 / 3600 in 7 test files (dot.test.js:40, hands-core.test.js:51, hands-thingof.test.js:174, lanes.test.js:140, prompts-page.test.js:23, …)
- `dot.waitPollMs` (src/dot/core.js:97) — wait_for poll interval; DESIGN.md only · tests: seam: 10 at hands-core.test.js:655, hands-thingof.test.js:184,203 (3 sites, 2 files)
- `memory.minTokensBetweenHandoffs` (src/memory/memory.js:51) — internal hysteresis; only the memory.md:149 config dump · tests: seam: 1000 at hands-core.test.js:921, memory.test.js:415,446,463 (7 sites, 3 files)
- `memory.chunkLines` (src/memory/memory.js:53) — internal batch size; memory.md:104,149 only · tests: seam: 40 at memory.test.js:882
- `memory.minChunkLines` (src/memory/memory.js:54) — internal floor; memory.md:149 only · tests: seam: 5 at memory.test.js:882
- `memory.inputChars` (src/memory/memory.js:56) — internal batch size; memory.md:78,104,149 only · tests: seam: 200 at memory.test.js:1120
- `memory.recallWindowTurns` (src/memory/memory.js:89) — "for hosts that show a window" — dsh keeps her session in the window, so always 0 here; memory.md:153 only · tests: real: 1 at recall.test.js:150
- `memory.recallWaitMs` (src/memory/memory.js:91) — prompt-assembly wait; memory.md:153 only · tests: seam: 1000 at recall.test.js:413
- `computer.readyTimeoutMs` (src/computer/vm.js:43) — VM readiness timeout; documented nowhere · tests: seam: 3000 at computer.test.js:168
- `qq.selfSettleMs` (src/qq/qq.js:62) — internal settle delay; documented nowhere · tests: seam: 20 at qq.test.js:786

### Unclear (1)

- `dot.autoUnblockDaily` (src/dot/core.js:63) — undocumented policy switch (lift a daily dsh-budget block the next day); need: does anyone run with false?

### Keep only because a doc row lists them (internal tuning numbers / internal switches; become constant candidates if the doc row goes) (64)

- `dot.notifyBatchMs` (src/dot/core.js:64) — internal debounce; SETTINGS.md:239 · tests: seam: 5 in 5 files (dot.test.js:40, hands-core.test.js:51, …)
- `dot.ownerQuietMs` (src/dot/core.js:71) — his-message debounce; SETTINGS.md:241 · tests: seam: 5 in 5 files (dot.test.js:40 …); dot.test.js:483 restores the default
- `dot.ownerMaxWaitMs` (src/dot/core.js:72) — debounce cap; SETTINGS.md:242 · tests: seam: 30 in 5 files (dot.test.js:40 …)
- `dot.ownerTypingMaxMs` (src/dot/core.js:73) — debounce cap while typing; SETTINGS.md:243 · tests: only the default (dot.test.js:483)
- `dot.ownerPreemptMax` (src/dot/core.js:77) — internal count; SETTINGS.md:244, qq.md
- `dot.loopRepeat` (src/dot/core.js:82) — internal limit; SETTINGS.md:245; prompt-page note scripts/prompts.mjs:109 · tests: seam/real: 3 at dot.test.js:655
- `dot.handsMaxMs` (src/dot/core.js:93) — internal limit; SETTINGS.md:223
- `dot.awaitMs` (src/dot/core.js:95) — internal limit; SETTINGS.md:251
- `dot.waitMaxMs` (src/dot/core.js:96) — internal limit; SETTINGS.md:251 · tests: seam: 200 at hands-core.test.js:655, hands-thingof.test.js:184,203
- `dot.handsStuckHoldMs` (src/dot/core.js:98) — internal timer; SETTINGS.md:230
- `dot.reachUnansweredMs` (src/dot/core.js:120) — internal timer; SETTINGS.md:62,224; prompt-page note scripts/prompts.mjs:105
- `dot.interludeQueueMax` (src/dot/core.js:121) — internal limit; SETTINGS.md:246
- `dot.interludeTaskTtlMs` (src/dot/core.js:122) — internal limit; SETTINGS.md:247; also handed to interlude as dshDot().taskTtlMs
- `dot.howtoMinSteps` (src/dot/core.js:128) — internal threshold; SETTINGS.md:228; prompt-page note scripts/prompts.mjs:124 · tests: seam: 3 at hands-core.test.js:437,974
- `dot.howtoMaxChars` (src/dot/core.js:129) — internal limit; SETTINGS.md:228; prompt-page note scripts/prompts.mjs:124
- `dot.turnStallMs` (src/dot/core.js:133) — internal timer; SETTINGS.md:248,263 and settings-page label of llm.maxBackgroundWaitSeconds · tests: only the default (turn-watch.test.js:10)
- `dot.ownerLostMs` (src/dot/core.js:135) — internal timer; SETTINGS.md:249; prompt-page note scripts/prompts.mjs:117 · tests: seam: 40 at hands-core.test.js:596
- `dot.failureNoticeMs` (src/dot/core.js:137) — internal rate limit; SETTINGS.md:70,250 · tests: seam: 0 at hands-core.test.js:596,942,1020
- `interlude.trimSections` (src/interlude/core.js:54) — internal list of host prompt sections dropped; interlude.md:39
- `interlude.canonOnly` (src/interlude/core.js:55) — internal prompt-shaping switch; interlude.md:40 · tests: real: true at interlude.test.js:166
- `interlude.voice` (src/interlude/core.js:58) — switch, default off; interlude.md:41, prompt-page notes scripts/prompts.mjs:86,87 · tests: real: true at interlude.test.js:310,317
- `interlude.identityFile` (src/interlude/core.js:59) — extra Canon text file; interlude.md:42
- `memory.consolidateEveryLines` (src/memory/memory.js:52) — internal trigger; SETTINGS.md:170 · tests: seam: 1000 in 32 sites / 4 files (memory.test.js:218 …)
- `memory.openKeepDaysAfterDue` (src/memory/memory.js:59) — internal expiry; SETTINGS.md:172
- `memory.openKeepDaysIdle` (src/memory/memory.js:60) — internal expiry; SETTINGS.md:173
- `memory.otherMemoryServices` (src/memory/memory.js:68) — extension list ("add names as you meet them"); memory.md:149,157
- `memory.recallCandidates` (src/memory/memory.js:77) — retrieval tuning; SETTINGS.md:180 · tests: real: 5 at recall.test.js:454
- `memory.recallTopK` (src/memory/memory.js:78) — retrieval tuning; SETTINGS.md:178 · tests: real: 2/8/5 at recall.test.js:131,150,351
- `memory.recallMaxTokens` (src/memory/memory.js:79) — retrieval budget; SETTINGS.md:178 · tests: real: 40/50 at recall.test.js:158,496
- `memory.recallRecentTurns` (src/memory/memory.js:80) — retrieval tuning; SETTINGS.md:179 · tests: real: 0/3 at recall.test.js:50,532
- `memory.recallNeighbors` (src/memory/memory.js:81) — retrieval tuning; SETTINGS.md:179 · tests: real: 0 at recall.test.js:50
- `memory.recallRerankMin` (src/memory/memory.js:82) — retrieval tuning; SETTINGS.md:181 · tests: real: 0.2/0.99 at recall.test.js:471,479
- `memory.recallMinQueryLength` (src/memory/memory.js:83) — retrieval tuning; SETTINGS.md:182 · tests: seam: 0 at memory.test.js:392,793,1277, recall.test.js:50
- `memory.recallContrast` (src/memory/memory.js:86) — retrieval tuning; SETTINGS.md:182 · tests: seam: 0 at recall.test.js:50
- `memory.recallMinScore` (src/memory/memory.js:87) — retrieval tuning; SETTINGS.md:182 · tests: real: 0.45 at recall.test.js:351
- `memory.recallLexical` (src/memory/memory.js:88) — BM25 channel switch; SETTINGS.md:183 · tests: real: false at recall.test.js:462
- `memory.factsShown` (src/memory/memory.js:95) — internal tuning; SETTINGS.md:186 · tests: only the default (facts.test.js:42)
- `memory.factsPicked` (src/memory/memory.js:96) — internal tuning; SETTINGS.md:186 · tests: only the default (facts.test.js:42)
- `memory.factsWaitMs` (src/memory/memory.js:97) — internal wait; SETTINGS.md:186
- `phone.tag` (src/phone/phone.js:41) — system image flavour; phone.md:26 · tests: unit tests pass the default
- `phone.avd` (src/phone/phone.js:43) — AVD name; phone.md:27 · tests: unit test 'a' at phone.test.js:486,499
- `phone.installers` (src/phone/phone.js:61) — internal package list; phone.md:39
- `phone.keepAliveEveryMinutes` (src/phone/phone.js:63) — internal interval; phone.md:36
- `phone.channel` (src/phone/phone.js:65) — emulator release channel; phone.md:41
- `phone.bootSlowMs` (src/phone/phone.js:67) — internal threshold; SETTINGS.md:113
- `phone.restartDelayMs` (src/phone/phone.js:68) — internal delay; phone.md:42 · tests: seam: 10 at phone.test.js:135
- `phone.aliveEveryMs` (src/phone/phone.js:69) — internal interval; phone.md:90 (prose) · tests: seam: 20 at phone.test.js:135
- `phone.liveStream` (src/phone/phone.js:71) — fallback switch (screencaps only); phone.md:33
- `phone.notifyPollMs` (src/phone/phone.js:76) — internal interval; phone.md:44
- `phone.notifyApps` (src/phone/phone.js:77) — allow-list (default all); phone.md:44
- `phone.notifyCatchUpMs` (src/phone/phone.js:79) — internal window; SETTINGS.md:117
- `phone.toolCallTimeoutMs` (src/phone/phone.js:85) — internal timeout; phone.md:45
- `gate.shellPatterns` (src/computer/gate.js:35) — security table users are told they may override (computer.md:148, SETTINGS.md:144)
- `gate.vmHome` (src/computer/gate.js:42) — named as overridable (computer.md:148); in fact fixed by the image (see computer.user)
- `gate.fileTools` (src/computer/gate.js:45) — named as overridable (computer.md:148)
- `gate.protectedPaths` (src/computer/gate.js:49) — named as overridable (computer.md:148)
- `gate.readOnlyTools` (src/computer/gate.js:59) — named as overridable (computer.md:148)
- `gate.alwaysAskTools` (src/computer/gate.js:66) — named as overridable (computer.md:148)
- `qq.snowlumaMcp` (src/qq/qq.js:33) — feature switch; qq.md:116
- `qq.wsPort` (src/qq/qq.js:36) — port inside the VM (loopback); qq.md:119 · tests: validation test only (qq.test.js:338)
- `qq.autoStart` (src/qq/qq.js:40) — switch; qq.md:126
- `qq.scoreMaxPerMinute` (src/qq/qq.js:48) — internal rate limit; qq.md:121
- `compat.refreshMs` (src/compat/qq-bridge.js:56) — internal cache interval; SETTINGS.md:280, qq-bridge.md:68 · tests: seam: 0 at compat.test.js:143 (every harness)
- `llm.retryHoldMaxSeconds` (src/llm-gate.js:51) — internal cap; SETTINGS.md:265 and the holdRetries page label

## Part A — keys missing from `defaults`, and documented defaults that differ from the code

**In `src/settings-schema.js` but in no `defaults`:** none. All 64 entries name real keys; test/settings-schema.test.js checks this, per the header of src/settings-schema.js:3.

**In docs/SETTINGS.md section tables but in no `defaults`:** `phone.enabled` (:100), `qq.enabled` (:149), `memory.enabled` (:167), `interlude.enabled` (:209), `dot.enabled` (:220); `computer`/`gate`/`compat`/`llm` have no `enabled`. These rows are not stale: each component reads `cfg.enabled === false` (src/phone/phone.js:401, src/qq/qq.js:537, src/memory/memory.js:309, src/interlude/core.js:171, src/dot/core.js:224). The key is simply undeclared, so the page and the schema test cannot see it.

**In other docs but nowhere in the code:**
- docs/DOT-PAGE.md:63 `phone.crashDialog` (default `false`) and docs/DOT-PAGE.md:66 `computer.whenNotReady` (default `fail`). `grep -rn "crashDialog\|whenNotReady" src scripts lib test` finds nothing.
- docs/DOT-PAGE.md:55 says the form shows "`phone` 全部、`computer` 全部、`qq` 全部、`dot` 里非提示词类的项". The schema has 16/45 phone, 8/19 computer, 14/24 qq (one of them the hidden `token`) and 15/48 dot keys.
- docs/INTERLUDE-DESIGN.md:82 names `minIntervalMinutes`; docs/DESIGN.md:170,650 name `phoneCheckEveryMinutes` and `notifyHours`. These are design history, and DESIGN.md:650 says they were removed.
- docs/memory.md:153 lists seven 0.19 keys as "不再使用". That is correct; they are not in `defaults`.

**Documented as no longer read, yet still in `defaults` (the dead keys):** `phone.leaseIdleMs`/`leaseWaitMs` (docs/SETTINGS.md:118), and `interlude.maxTokens`, `imBot`, `imTarget` (docs/interlude.md:47).

**Documented default ≠ code default:**

| key | documented | code |
|---|---|---|
| `memory.limits` | `{ owner: 1375, self: 2200, open: 800, impression: 80 }` (docs/SETTINGS.md:171, docs/memory.md:149) | `DEFAULT_LIMITS = { owner: 1375, self: 2200, open: 800, impression: 80, words: 600 }` (src/memory/store.js:27, used at src/memory/memory.js:58,307) |
| `computer.mounts` / sharing | "自动（见第三节）" (docs/computer.md:139). Section 3 (docs/computer.md:97–99) and docs/computer.md:13,49 say the session's workspace is shared automatically; the cordis.patch.yml:280 comment says "Default: each session's workspace, shared on first use" | `mounts: []` (src/computer/vm.js:37) with `autoShare: false` (src/computer/vm.js:42): `ensureShared` returns at once unless `cfg.autoShare` (src/computer/vm.js:310). docs/SETTINGS.md:128–129 has it right |
| `dot.scope` meaning | the comment at src/dot/core.js:59 (`'home'` = cwd inside home) and docs/qq-bridge.md:32 (`dot.scope: all` making sessions hers) | only `.includes('im')` / `=== 'all'` → IM-session tracking (src/dot/sessions.js:42); `isDotSession` ignores scope (src/dot/sessions.js:54–55) |
| `computer.port` | `18080` default in `defaults` (src/computer/vm.js:29) | always set by cordis.patch.yml:275 (`Number(process.env.DSH_COMPUTER_PORT ?? 18080)`); a `port` in dsh-dot.json is dropped (src/computer/vm.js:219). SETTINGS.md:135 says so; consistent, but the `defaults` value is only a fallback |

Every other default in the SETTINGS.md tables matches the code: all 129 rows were compared. The tables in docs/phone.md:25–46, docs/qq.md:114–126, docs/interlude.md:35–47, docs/qq-bridge.md:63–68 and docs/computer.md:139–149 also match, except for the mounts row above.

**Comments in `defaults` that mislead:**
- src/dot/core.js:81: "Notifications from these apps are conversations …" is an orphan. Its key is gone, and the comment sits above `loopRepeat`.
- src/dot/core.js:94: "wait_for … the longest one wait lasts, and how often the code looks" sits above `awaitMs`, which is the ledger's await time. The comment belongs to `waitMaxMs`/`waitPollMs` (:96–97).
- src/dot/core.js:113: the tail of the `sameErrorStop` line, "// a thing's details as the voice gets them (…)", describes `sayDetailChars` (:111).

## Part B — prompts

**Totals:** 212 files in `src/prompts/`, 53,762 bytes (UTF-8). The ids form 49 families (first two id segments).

**Unreferenced ids: none.** Method:
1. Every id was searched as a quoted literal (`'id'`, `"id"`, `` `id` ``) in `src/` (outside `src/prompts/`), `lib/` and `ui/src/`, with `//` and `/* */` comment text stripped (`prompt-refs2.mjs`). Each of the 212 ids has at least one hit. The ones with exactly one hit are listed in `prompts2.json`, for example `dot.busy.chat` at src/dot/turns.js:221 and `dot.hands.system` at src/dot/core.js:352.
2. Dynamic construction was searched for and not found: no template literal or concatenation builds an id. `grep -rnE "\`(dot|qq|phone|memory|interlude)\.[a-z.-]*\$\{|'(dot|…)\.[a-z.-]*\.' *\+"` finds only scripts/prompts.mjs:120, which is a literal list.
3. Every call whose first argument is not a literal was resolved:
   - src/dot/text.js:64 `prompt(CAUSE_WORDS[r.cause] ?? CAUSE_WORDS['broke-off'])`: a table of 7 literal ids at src/dot/text.js:69. Each cause is produced somewhere: `no-session` src/dot/hands.js:163, `interrupted` :182, `broke-off` :184, `no-result` :189, `not-reached` :261, `same-error` :125, `restart` src/dot/arrive.js:213.
   - src/dot/text.js:78 `prompt(id)`: `id` is one of 7 literals chosen at src/dot/text.js:77.
   - src/dot/turns.js:58 `prompt(ACCOUNT[kind])`: the table `{ quota: 'dot.account.quota', auth: 'dot.account.auth' }` at src/dot/turns.js:56.
   - scripts/prompts.mjs:182,185,196,205,311 `P.raw(id)`: the prompt-editor page. Its ids come from its own manifest, which lists all 212.
   - `src/prompts.js` itself builds no ids; `list()` enumerates the directory.
4. Code that is never called: no named function that references a prompt id is unused. `deadfns.mjs` finds only `resetPrices` (src/price.js:130) and `phoneEndpoint` (lib/client.js:502), and neither touches prompts.

test/prompts.test.js:15 already asserts "every file in src/prompts is used by the code, and every id the code names has a file". Its check also counts literals in comments; the stricter check above agrees with it.

**Ids referenced in code with no file: none.** Every literal passed to `prompt(…)`/`table(…)`/`raw(…)` exists, and so does every literal of the form `(dot|qq|phone|memory|interlude).x`. The look-alikes are not prompts: `'dot.scenes'` is a localStorage key (src/dot/panel.js:125,237); `memory.json`, `memory.md` and `memory.v019.json` are file names.

**Table files** (`key=value` per line, read with `table()`): `dot.now`, `memory.daily.bank`, `memory.extract.things`, `memory.handoff`, `memory.standing`. Every key in them occurs as a token in `src/`.

### Bytes per family

| family | files | bytes | | family | files | bytes |
|---|---|---|---|---|---|---|
| dot.hands | 61 | 11322 | | dot.card | 1 | 254 |
| memory.extract | 3 | 5932 | | interlude.later-tool | 1 | 250 |
| dot.howto | 4 | 5568 | | qq.stickers | 1 | 248 |
| dot.say | 27 | 4061 | | interlude.voice | 1 | 238 |
| memory.daily | 2 | 3251 | | interlude.later | 4 | 213 |
| dot.rules | 1 | 2215 | | dot.scheduled | 1 | 201 |
| dot.hands-tool | 1 | 2034 | | dot.reach | 3 | 187 |
| memory.facts | 3 | 1899 | | dot.setup | 1 | 185 |
| dot.gates | 12 | 1778 | | dot.reply-check | 3 | 179 |
| phone.device | 4 | 1560 | | dot.write | 1 | 172 |
| qq.channel | 4 | 1438 | | dot.drift | 1 | 165 |
| memory.standing | 1 | 1238 | | dot.computer | 1 | 162 |
| interlude.free | 4 | 839 | | dot.pushes | 1 | 155 |
| dot.plain | 18 | 829 | | dot.woke | 2 | 127 |
| dot.account | 3 | 765 | | qq.send-interrupted | 1 | 110 |
| qq.score | 3 | 762 | | dot.turn-lost | 1 | 95 |
| dot.notification | 10 | 750 | | dot.owner-interrupt | 1 | 88 |
| dot.things | 9 | 642 | | dot.now | 1 | 87 |
| dot.say-tool | 1 | 633 | | dot.loop-stopped | 1 | 82 |
| dot.turn-overflow | 2 | 580 | | dot.lean | 1 | 80 |
| phone.hers | 1 | 559 | | dot.setup-done | 1 | 77 |
| phone.stickers | 1 | 429 | | dot.turn-failed | 1 | 77 |
| memory.handoff | 1 | 381 | | dot.busy | 1 | 16 |
| memory.recall | 1 | 315 | | | | |
| qq.faces | 1 | 268 | | | | |
| dot.owner-words | 3 | 266 | | | | |

Seven files account for 20,887 bytes (39%): `dot.hands.system` 4043 B, `memory.extract` 5512, `dot.howto.reflect` 2768, `memory.daily` 2478, `dot.rules` 2215, `dot.hands-tool` 2034, `dot.howto.nightcheck` 1837. The 60 other `dot.hands.*` files together are 7,279 B.

### What selects among the members of the big families

**`dot.hands.*` (61 files, 11,322 B).** By reader, then by what selects:
- **Her: what her `hands` tool returns** (src/dot/tools.js), selected by what happened to her call:
  - `started`, `added`, `add.idle`, `stopped`, `which` (:35)
  - `busy` / `busy.again` / `busy.other` (:16–20, by who holds the place)
  - `nothing` (:65,80), `host.his` (:72)
- **Her: a thing came back** (src/dot/hands-wiring.js:344–376, src/dot/arrive.js:171):
  - the wrapper is `result`, or `ask` / `ask.him` (:364–366, by whose decision it is)
  - add-ons: `result.his` / `ask.his` (:370, "this was his business"), `result.answered` / `result.awaiting` (:369, by the ledger's await state)
  - screenshot label: `screen` / `screen.computer` (:376, by device)
- **Her: the status line inside that result** (src/dot/text.js:60–69):
  - by outcome: `status.done` / `status.done.web` / `status.done.host` (also by place), `status.stuck`, `status.timeout`, `status.stopped` / `status.stopped.his` (also by who stopped it), `status.failed`
  - by cause, inside `failed`: `cause.restart`, `no-session`, `interrupted`, `broke-off`, `no-result`, `not-reached`, `same-error`
  - by note: `status.own-words`, `status.reply-check`
- **Her: refused for acting directly:** `instead` (src/dot/hands-wiring.js:540).
- **Her hands: the task text** (src/dot/tools.js:62–81):
  - by place: `where.phone` / `where.computer` / `where.web` / `where.host` (:81)
  - `after` (:77, carrying on from a stopped thing), `words` (:62,66, text to type verbatim)
- **Her hands: their tools and rules:**
  - `system` (src/dot/core.js:352)
  - tool descriptions: `ask-tool` (:408), `wait-tool` (:419), `done-tool` (:453)
  - tool results: `asked` / `idle` (:410), `wait.met` / `wait.waited` / `wait.timeout` (:421, by outcome), `done` / `done.unsaid` / `done.unsaid-awaiting` (:455, by what is missing), `done-missing` (:327)
  - nudges and refusals: `same-error` (:142), `same-screen` (:164), `own-words` (:606), `reply-check` (:617)
- **Another session using a held device:** `held` (src/dot/hands-wiring.js:520).

**`dot.say.*` (27, 4,061 B):**
- The written-for-her call (src/dot/say.js):
  - opening, by whether he spoke: `dialogue` / `dialogue.unprompted` (:93)
  - closing, by the kind of reply: `end` / `end.unprompted` / `end.where` (:97)
  - `report` / `report.unprompted` / `report.may` / `report.his` / `report.about` (:113–116, 153–154)
  - stickers: `stickers` / `stickers.none` (by whether her sticker folder is empty), with `faces` (:88,112,152)
  - `about`, `fact`, `past`, `lead`
- `fact.none` / `fact.running` (src/dot/voice.js:110–111, by whether something is running).
- Results of her `say` tool: `said` / `interrupted` / `failed-images` (src/dot/voice.js:159, by delivery outcome), `silent` / `unsent` (src/dot/tools.js:95).
- `style` (src/dot/voice.js:146), `note` (src/dot/core.js:316), `instead` (src/dot/hands-wiring.js:600).

**`dot.plain.*` (18, 829 B):** fallback words to him when the voice call cannot run (src/dot/voice.js:88–102, src/dot/text.js:77), selected by:
- ledger outcome: `done` / `done.bare` (with or without a summary), `notdone`, `stuck`, `stopped`
- `how.timeout`, `how.failed`, `how.failed.restart`
- who stopped it: `how.stopped.him` / `.her` / `.talking`
- gate tier: `gate.ask` / `gate.him`
- await state: `answered` / `awaiting`
- count: `opened` / `opened.many`
- plus `summary`

**`dot.gates.*` (12, 1,778 B):** selected by the gate tier, and paired by reader:
- the hands see the long form: `ask`, `him`, `forbid`, `refuse` (src/dot/hands-wiring.js:490–502), `shell` (:554)
- the ledger question gets the short `*.q` form: `ask.q`, `him.q`, `spend.q` (:60, :495, :500, :328)
- her side: `asked.her` (:84, tools.js:95), `ok` / `ok.refused` / `ok-tool` (src/dot/tools.js:112–114)

**`dot.notification.*` (10, 750 B):** the wrapper is `notification` (src/dot/text.js:180). Selected by:
- the channel of the messages: `how-qq` / `how-mixed` / `how-app` (:179)
- `many` (count), `busy` (arrived during a turn), `cards`, `unverified`
- `awaited` / `awaited.maybe` (src/dot/arrive.js:171–172, one or several things waiting on that sender)

**`dot.things.*` (9, 642 B):** one line per ledger state (src/dot/things.js:75–94):
- `running`, `stuck`, `asking`, `awaiting`, `untold` / `untold.done`
- `stopped.his` / `stopped.her` (by who stopped it)
- `more`

**Smaller families:**
- `qq.channel` (owner / score / no-stickers, src/qq/qq.js:310–312)
- `phone.device` (wake / no-wake / number, src/phone/phone.js:379–385)
- `interlude.free` (budget / over / typing, src/interlude/core.js:110,330–362)
- `interlude.later` (ok / used / night / not-own, src/interlude/core.js:416)
- `memory.extract` (+ input, things), `memory.facts` (write / pick / header), `memory.daily` (+ bank)
- `qq.score` (system / user / who)
- `dot.howto` (reflect / review / nightcheck / given)
- `dot.account` (quota / auth / until)
- `dot.owner-words` (plain / busy / unsent), `dot.reach` (plain / waiting / unanswered), `dot.reply-check` (plain / phrases / stage)
- `dot.turn-overflow` (first / again), `dot.woke` (plain / morning)

### Identical or near-identical members (facts only)

Similarity is 1 − Levenshtein/length, computed on whitespace-stripped text with placeholders normalised (`fam.mjs`). Nothing is byte-identical.

| pair | similarity | what differs |
|---|---|---|
| `dot.say.faces` (273 B) / `qq.faces` (268 B) | 0.88 (cross-family) | the same list of 22 QQ faces (14 微笑 … 326 生气); only the lead-in differs ("单独一行写 [face:编号]" / "face:<编号>，常用的"). Used at src/dot/say.js:88,112,152 and src/qq/qq.js:312 |
| `dot.hands.screen` / `dot.hands.screen.computer` | 0.80 | "手机" vs "电脑" in a 10-character line |
| `dot.hands.where.phone` / `dot.hands.where.computer` | — (6 chars each) | "（在手机上）" vs "（在电脑上）" |
| `dot.hands.status.stopped` / `dot.hands.status.timeout` | 0.80 | same tail "可能已经做了一部分，做到哪儿看图——别当成什么都没做"; different first clause |
| `dot.hands.status.done.host` / `dot.hands.status.done` | prefix | `done.host` ("手收尾了——成没成看结果") is the first half of `done` (which adds "，屏幕现在什么样看图") |
| `dot.hands.wait.met` / `wait.waited` / `wait.timeout` | 0.82 (met/waited) | all three carry the same block "（屏幕上现在有这些，括号里是点它的位置） {screen}" |
| `dot.plain.opened` / `dot.plain.opened.many` | 0.82 | "这件事" vs "你说的这 {n} 件事…都" |
| `dot.gates.ask` / `dot.gates.him` | — | same frame "这一步…：{what}。已经记下了，会去…。…用一句话说你停在哪…，然后结束。" |
| `dot.gates.ask.q` / `dot.gates.him.q` | — | "要他点头：{what}" vs "要他本人来：{what}" |
| `dot.hands.ask` / `dot.hands.ask.him` | — | same frame (stamp, task, question, text, "这件事到这儿停了，手机电脑留在原处"); the closing instructions differ |
| `dot.turn-overflow` / `dot.turn-overflow.again` | — | same frame (⚠️ line, `/dot memory handoff`, 原因：{error}, {hint}); the middle sentence differs |

## Part C — commands

Definitions: `/dot` is in src/dot/command.js:28–58, with hint :31. `/dot memory …` and `/dot people …` are handled in src/memory/memory.js:974–996, and `/dot memory recall …` in src/memory/recall.js:625–682. The others are `/interlude` (src/interlude/core.js:466–512, hint :468), `/qq` (src/qq/qq.js:1406–1440, hint :1408), `/phone` (src/phone/phone.js:1067–1110, hint :1069) and `/computer` (src/computer/vm.js:422–437, hint :426). Docs compared: docs/USAGE.md:48–54, README.md, README.en.md and the other docs.

**Exist, but not in docs/USAGE.md or README:**
- `/dot owed` and `/dot close <id> [why]` (src/dot/command.js:36–38). Only docs/DESIGN.md:1009 (internal) mentions them.
- `/dot memory recall backend|key|model|rerank|mirror|rebuild|test` (src/memory/recall.js:635–673). USAGE.md:49 shows only "recall …". All seven are documented in docs/memory.md:55, so this is a USAGE.md gap only.
- Any other text after `/dot` falls through to the status view (src/dot/command.js:57 `status(arg)`). `test` is the only word with an effect: it sends a test IM (src/dot/status.js:135). That one is documented (USAGE.md:48).

**Documented, but do not exist:**
- `/dot people drop <id>`, in the command's own hint (src/dot/command.js:31). The code has `approve`, `merge` and `forget` (src/memory/memory.js:977–979). The hint also omits `merge` and `voicetest`, and `test` is missing from the hint (it is in USAGE).
- `/interlude now` (docs/INTERLUDE-DESIGN.md:48,98, design history). There is no such branch at src/interlude/core.js:470–512.
- `/dot check` (docs/DESIGN.md:170). DESIGN.md:650 records its removal.

**Match exactly:** `/interlude`, `/phone`, `/computer` and `/qq` (USAGE.md:51–54 against their hints and parsers).

Hooks were not audited beyond the command handlers above.
