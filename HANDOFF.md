# Jevstice handoff

## Jevstice 2.5.0 - 2026-12-13

The isolated source archive at `69fdfd2` includes PR #4 and the integration fixes.
`bun run typecheck`, `bun tools/live-smoke.ts direct --scenario diagnostics` and
`JEV_TEST_NATIVE_BASELINE=1 bun test` passed (1,121 passed, 0 failed, 2 TODOs).
The full run includes native OMP fixtures, not a live provider benchmark.
See [verification](tools/README.md#250-verification).

## Jevstice 2.4.1 release candidate

The isolated release candidate contains the patch at
`/tmp/jevstice-v2.4.1-release.upkS6J/release.patch` on commit `50595cfd31`.
Typecheck, Code Guard, and `JEV_TEST_NATIVE_BASELINE=1 bun test` passed:
1,078 passed, 0 failed, and 2 existing TODOs. The native OMP 19.4.1
probe and all 11 saved outcome cases passed without provider requests.
Logs, the source archive, and its SHA-256 checksum are under
`/tmp/jevstice-v2.4.1-release.upkS6J`. The candidate excludes uncommitted demo,
site, and local receipt changes.

GitHub published [Jevstice 2.4.1](https://github.com/veschin/jevstice/releases/tag/v2.4.1)
on 2026-12-02. Both `origin/main` and `v2.4.1` resolve to
`0dddeaf9a2d07da84a21ff5fcf2c04e49f6cbab8`. The published release receipt is
`/tmp/jevstice-v2.4.1-release.upkS6J/published-release.json`.

## Actionable ordinary diagnostics

The saved quota run remains inconclusive: Jev selected `deviates` at 0.99 and cited the
joint run at 0.56, below the 0.60 floor. The result retains that unconfirmed citation and
reports the local `batch:6` versus `4` failure separately. Its next action is to inspect
the existing command and output, not rerun it unchanged.

Verification: `bun run typecheck`, deep Code Guard (11 files), 300 focused tests, and 85
selected scenarios passed. The independent native probe passed on OMP 19.4.1
(`/tmp/jev-native-diagnostics-9Iu0OA/summary.json`). The saved-provider replay covered
all 11 outcome cases with no missing stages or provider calls
(`/tmp/jev-ordinary-final.46RPit.json`). This verifies local interpretation and host
delivery, not a change in live judge quality.

Freshness follow-up: an ordinary native `read` of A no longer supports a current fact check
after Bash overwrites the file with B. A late read receipt for A is also rejected; a fresh
read of B is usable, and the original diagnostic remains inspectable as historical.
`bun run typecheck`, deep Code Guard, 130 focused tests, and 92 selected scenarios passed.
The [native probe](/tmp/jev-native-diagnostics-vbsd2E/summary.json) and
[11-case saved replay](/tmp/jev-local-freshness-replay.MknDKp.json) passed without
provider calls.

Receipt-conflict follow-up: a confident positive answer backed by a failed execution
now stays inconclusive at requirement, plan-task, and integrated levels. The original
quota receipt still retains the low-confidence citation and the separate failed run.
`bun run typecheck`, deep Code Guard, 287 focused tests, and 85 selected scenarios passed.
The [native probe](/tmp/jev-native-diagnostics-ivxgfz/summary.json) recorded one judgment
for the failed verification across acceptance and completion, no false confirmation,
and no confirmed defect. The [saved replay](/tmp/jev-receipt-conflict-replay.EFjebP.json)
retained all 11 outcome cases without provider calls.

Citation-disposition follow-up: a below-floor citation remains inconclusive even when
another citation is usable. It is not recast as missing evidence or as a confirmed defect.
`bun run typecheck`, deep Code Guard, 290 focused tests, and 85 selected scenarios passed.
The [native probe](/tmp/jev-native-diagnostics-DCNCBj/summary.json) matched the result ID
and citation uncertainty across the tool, status, and model feedback. The
[11-case saved replay](/tmp/jev-citation-disposition.sxknzk.json) used no provider calls.

Outage-reuse follow-up: repeated outcome requests on unchanged evidence reuse the
unavailable result. Fresh verification can replace it without losing the exact historical
record. In the [native probe](/tmp/jev-native-diagnostics-Gou60Z/summary.json), the
unchanged request made zero additional judge dispatches and fresh evidence made one.
`bun run typecheck`, deep Code Guard, 290 focused tests, 85 selected scenarios, and the
[11-case saved replay](/tmp/jev-outage-replay.6hOQ8i.json) passed without provider calls.

Plan-freshness follow-up: ordinary outcome retains the artifact-specific stale reason
and rechecks the bound bytes even when the judge returns an outage. Changed plan
sections need another review only if the diagnostic is still useful. Typecheck, deep
Code Guard, 294 focused tests, and 102 selected scenarios passed (one existing TODO).
The [native probe](/tmp/jev-native-diagnostics-PTuSYJ/summary.json) recorded zero task
judge dispatches for a modified plan and successful session completion. The
[11-case saved replay](/tmp/jev-plan-replay.e0pLS1.json) used no provider calls.

Citation-action follow-up: inconclusive outcomes name the retained candidate IDs to
inspect, including successful commands and code excerpts. This does not confirm the
candidates. Typecheck, deep Code Guard, 297 focused tests, and 102 selected scenarios
passed (one existing TODO). The [native probe](/tmp/jev-native-diagnostics-LjGu7Q/summary.json)
matched the candidate action across the tool, status, and model feedback. The
[11-case saved replay](/tmp/jev-candidate-replay.5IhhG3.json) used no provider calls.

Exit-only follow-up: a failed Bash invocation with no verifier output no longer
supports a confirmed defect, even if Jev confidently selected `deviates`. The
receipt and unconfirmed candidate remain visible. A recorded assertion mismatch
can still support a defect. Typecheck, deep Code Guard, 300 focused tests, and
102 selected scenarios passed (one existing TODO). The
[native probe](/tmp/jev-native-diagnostics-2VVMeZ/summary.json) and
[11-case saved replay](/tmp/jev-exit-only-replay.GXsGgU.json) used no provider calls.

Component-evidence follow-up: a confident positive integrated verdict cannot reuse
accepted task evidence while ignoring another failed execution. The original task
citation stays unconfirmed for integration, and the next action names the failed
receipt without calling it a defect. The [native probe](/tmp/jev-native-diagnostics-hyKe30/summary.json)
also verified that separate passing joint evidence can establish integration despite an
unrelated failed check. Typecheck, deep Code Guard, 300 focused tests, 102 selected
scenarios (one existing TODO), and the [11-case replay](/tmp/jev-component-replay.nd6ozk.json)
passed without provider calls.

Evidence-label follow-up: when numbered options have identical headings, the judge sees
a bounded literal excerpt around the first difference; the full receipts and their IDs
are unchanged. The [native probe](/tmp/jev-native-diagnostics-yA1iJP/summary.json) checked
this on two long Bash commands with the same retained heading. Typecheck, deep Code
Guard, 301 focused tests, 102 selected scenarios (one existing TODO), and the
[11-case saved replay](/tmp/jev-label-replay.8xaDpM.json) passed without provider calls.

Consultation-reuse follow-up: unchanged ordinary consultations return the original
result ID and answer, including an inconclusive candidate or an outage; current
bindings still require fresh plan bytes. The [native probe](/tmp/jev-native-diagnostics-0Cb7PS/summary.json)
observed one dispatch on the original consultation, none on the duplicate, and one
after a work revision change. Typecheck, deep Code Guard, 303 focused tests, 102
selected scenarios (one existing TODO), and the [11-case replay](/tmp/jev-consult-replay.ZqJy68.json)
passed without provider calls.

## Consultation and outcome evidence

Ordinary outcome rejects verification that spans an observed workspace mutation, including a
background job whose launch receipt arrives after the mutation. The job still settles. The
controller uses native observations, not a continuous filesystem snapshot; changes outside
the host's observed tool stream are not covered by this claim.

The native OMP workflow with `openai-codex/gpt-6-luna` passed the host smoke, including mounted
Jev calls and observed work (`/tmp/jev-live-smoke-lpaudy/summary.json`). The plan diagnostic
accepted one of three tasks; the host smoke result does not imply plan acceptance. The
DeepSeek attempt was rejected before tool execution with `402 Insufficient Balance`.

The isolated OMP RPC probe (`bun tools/native-diagnostics.ts`) shows `Pending` without adding a
verdict, including through `/jev-status`. Status commands no longer enter the owner's task input.
An in-flight check does not delay session settlement. See
[`tools/README.md`](tools/README.md#issue-3-task-and-integrated-acceptance) for native receipts
and the comparison against the live synthetic cohort.

A paired TypeSafe probe on eight requirements and twelve synthetic observations reproduced
`max_tokens_exceeded` with 223,468 request bytes. Referencing evidence by ID reduced the real
request to 46,068 bytes without removing any observations. The same service returned all 24
answers, and the ordinary outcome path reviewed all eight requirements.

JEV-08 also ran the existing `workflow-comparison.ts` on `slug` with one run per arm. Both
sets of files passed independent checks. The baseline reached its deadline without a final
response; the candidate completed. This single pair does not establish a causal difference.
See the linked tools reference for the exact commands and receipt semantics.

Post-audit verification: `bun run typecheck` and deep Code Guard passed; nine focused files
passed 320 tests with `JEV_TEST_NATIVE_BASELINE=1`, and the selected Gherkin suites passed 92
scenarios. `bun tools/native-diagnostics.ts` passed on OMP 19.4.1
(`/tmp/jev-native-diagnostics-ITrLsO/summary.json`).

The saved TypeSafe export replays all 11 outcome cases without transport. Replaying after the
message correction changes only the quota-defect explanation, not its inconclusive status
(`/tmp/jev-audit-replay-final.qfZGwd.json`). The archived two-arm comparison verified 5/5
artifact checks per arm; `diagnosticCallsDelta` is null because two candidate eval operations
have no dispatch receipts (`/tmp/jev-j08-codex-auth.FafFDr/summary.json`).
The advisory session outcome (`result-21`) left three requirements unresolved and recorded
neither approval nor a defect.

The lifecycle follow-up reproduced three failures before the fix: late launch receipts after
an off/on round trip, lost verification on registration of the same request, and stale
feedback after a fresh read-only command. After the fix, deep Code Guard and `bun run
typecheck` passed, along with 68 controller tests and 78 selected Gherkin scenarios.
`bun tools/native-diagnostics.ts` passed on OMP 19.4.1
(`/tmp/jev-native-diagnostics-iyjij2/summary.json`), including completion before the judge
replied and a successful write without a judge key.

The cross-request audit reproduced stale verification after an earlier request's late
mutation and reproduced lost acceptance after a mounted `--json` call on OMP. The final
checks passed: deep Code Guard, `bun run typecheck`, 70 controller tests, 78 selected Gherkin
scenarios, and `bun tools/native-diagnostics.ts` on OMP 19.4.1
(`/tmp/jev-native-diagnostics-O3V8aK/summary.json`). The controller tests cover both background
and synchronous results from the earlier request; the native run covers the mounted alias
and confirms ordinary completion while the judge is pending or unavailable.

The mode round-trip audit reproduced three false approvals or replays: a mutation already
pending when checks were switched off, a launch receipt arriving after re-enabling, and a
synchronous terminal receipt arriving after re-enabling. The regression tests also verify
settlement via context and native `wait` while checks are off. Deep Code Guard, `bun run
typecheck`, 74 controller tests and 78 selected Gherkin scenarios passed. The native smoke
on OMP 19.4.1 confirmed completion before the judge replied and a successful write without
a key (`/tmp/jev-native-diagnostics-BdPkaW/summary.json`).

The background-verification race reproduced in both manual and automatic outcome checks.
A read-only launch reported after the judge was called used to leave its answer current.
The controller now advances the observation version without changing the source revision.
Deep Code Guard, `bun run typecheck`, 76 controller tests, and 78 selected Gherkin scenarios
passed. The OMP 19.4.1 smoke passed (`/tmp/jev-native-diagnostics-OAZknf/summary.json`),
including session completion before the judge replied and a successful write without a key.

The shared-outcome audit reproduced two historical records for one in-flight judge request
joined by both manual and automatic acceptance. The shared request now writes and returns
a single result ID. Deep Code Guard, `bun run typecheck`, 77 controller tests, and 78 selected
Gherkin scenarios passed. The OMP 19.4.1 native smoke passed
(`/tmp/jev-native-diagnostics-pXqAKe/summary.json`), including completion before the judge
replied and a successful write without a key.

The Bash output audit reproduced a current approval after a mutating result had arrived
but before its host artifact finished reading. Regression tests cover the invalidation,
recovered output, missing artifacts, superseding mutations, and concurrent independent
receipts. Deep Code Guard, `bun run typecheck`, 81 controller tests, and 85 selected Gherkin
scenarios passed. The OMP 19.4.1 native smoke passed
(`/tmp/jev-native-diagnostics-87HsHV/summary.json`), including completion before the judge
replied and a successful write without a key.

The file-evidence audit reproduced four failures: stale outcome code after a failed batch or
relative alias, and stale fact-check evidence after a failed batch or multi-path AST edit.
All four regressions passed after the repair. Deep Code Guard, `bun run typecheck`, 97 focused
tests, and 85 selected Gherkin scenarios passed. The OMP 19.4.1 native smoke passed
(`/tmp/jev-native-diagnostics-QUCuv3/summary.json`), including completion before the judge
replied and a successful write without a key.

The delayed-read audit reproduced stale citation reuse after a matching edit, a newer read,
an objective switch, and an off/on round trip. The regressions also confirm that an unrelated
edit does not discard an otherwise valid read and that a fresh read restores citation support.
Deep Code Guard, `bun run typecheck`, 102 focused tests, and 85 selected Gherkin scenarios
passed. The OMP 19.4.1 native smoke passed (`/tmp/jev-native-diagnostics-MBynG1/summary.json`),
including completion before the judge replied and a successful write without a key.

The expired-source audit reproduced seven stale fact-check cases: empty or failed native
reads and foreground or background Bash results, and a late mutation from the prior
diagnostic mode. Historical verdicts stay readable but cannot verify the expired quotes.
Deep Code Guard, `bun run typecheck`, 109 focused tests, and 85 selected Gherkin scenarios
passed. The OMP 19.4.1 native smoke passed (`/tmp/jev-native-diagnostics-Bq8CQB/summary.json`),
including completion before the judge replied and a successful write without a key.

The background receipt audit reproduced three stale-result cases for the same Bash command:
an older success after newer foreground or background output, and an older failure after
newer foreground output. The tests also confirm that different commands remain independent.
Deep Code Guard, `bun run typecheck`, 113 focused tests, and 85 selected Gherkin scenarios
passed. The OMP 19.4.1 native smoke passed (`/tmp/jev-native-diagnostics-JrEvTF/summary.json`),
including background verification across revisions, completion before the judge replied,
and a successful write without a key.

The 2.4.1 release candidate was verified from the selected commit diff, without local demos
or unrelated worktree changes. See [the release checks](tools/README.md#241-verification)
for the commands, evidence, and limits.
The repeat review excludes symbolic links and special files from workflow comparisons
without losing the run journal. Release checks passed on the isolated candidate.
The continuation review also verified citation invalidation and the source limit
across registered owner follow-ups.
Late Bash receipts no longer provide fact-check citations for a different request.
Comparison replay now derives delivery and failure notes from complete journals and
archived run data. New run receipts redact echoed provider credentials; the regression
uses a synthetic credential.
Consultation replay checks the reconstructed input against the captured provider request
before interpreting its response.
Outcome replay now preserves a recorded context-limit refusal and distinguishes it from
a missing answer.
Comparison launch preserves existing runs and skips the provider when credential lookup
fails.
Comparison launch validates the repeat count, time limit and task selection before starting
OMP.

## 2.4.0 release

Jevstice 2.4.0 adds optional issue and backlog diagnostics. The issue diagnostic separates author preparation and readback from developer understanding, development and acceptance. The backlog diagnostic offers review, resumption and cleanup proposals.

### Commit boundaries

| Include together | Keep separate or local |
| --- | --- |
| Runtime modules, registered schemas, unit and Gherkin tests, bundled skill and the corresponding README, PRD and changelog entries. | Site capture updates and the demo recorder belong in a separate change. The four modified PNGs have no current reference in `site/index.html`. |
| The executable smoke correction, verification notes and package version. The remote `v2.3.2` tag points at `1b1a2d3`, the OMP 19.1 routing fix; `451e588` introduced per-task acceptance. | Keep `TODO.md`, raw demo event data, local plans, configuration, credentials, caches and press drafts out of commits. Retain the scenario review ledger as historical evidence; rewritten scenarios do not inherit its verdicts. |

The release uses package version 2.4.0 and tag `v2.4.0`.

See [2.4.0 verification](tools/README.md#240-verification) for the current candidate's observed results and remaining release limits.

## Current contract

Jevstice records diagnostic judgment at visible OMP tool boundaries. It does not grant or withhold
execution permission. A failed check stays failed; an inconclusive answer establishes neither a
defect nor an approval; an unavailable or stale answer establishes nothing; a local argument error is
not checked because no judgment ran. Findings are disclosed with their original boundary, work
revision, exact submitted material and returned result. Ordinary effects and model completion
proceed independently from check acceptance.

The host owns tool execution and completion. The optional strict supervisor keeps its own
owner-authorized roots, resource limits, effect identity, durable ledger and pending-effect
reconciliation; Jev verdicts are evidence inside that runtime, not authority.

## Shared diagnostics and optional issue and TODO workflows

The two ordinary tools are optional. `jev_issue` separates author preparation and exact tracker
readback from developer understanding, development and delivery acceptance. A developer can reject
a proposed cause without losing an evidenced requirement. Delivery uses observed checks run after
the referenced development result and the last tracked edit, not submission text. `jev_todo`
separates necessity, useful checks, coverage, resumption, and cleanup. Neither tool grants
permission or makes external changes.

Ordinary results have session-local IDs. The current result may cite an earlier requirements, plan,
or fact-check result; amended inputs do not confer the earlier result. The project `TODO.md` retains
checks and their actual evidence across sessions. Its remaining items distinguish implementation
evidence, production judgment gaps, and checks that require a tracker authorization or an owner
cleanup threshold.

Current verification, including the successful native GitHub readback, the inconclusive editorial
verdict, and the GitLab authentication failure, is recorded in
[the native runs](tools/README.md#shared-diagnostics-and-optional-workflows).

## OMP 19.1 command routing

OMP 19.1 replaced `xd://` with shell tool commands. The bundled skill and the ordinary injected
workflow now follow the active host inventory. The strict supervisor keeps its Jev tools direct.
See [the native routing smoke](tools/README.md#omp-191-command-routing) for observed dispatches.

## Bundled Jevstice skill

OMP 19.0.1 returned `Unknown skill: jevstice` from an isolated linked checkout before the
skill was added. A fresh process outside the checkout then loaded the bundled skill with
both `omp plugin link <checkout>` and `omp --no-extensions -e <checkout>`. The owner's
existing profile loaded the same skill and the startup instruction from global `AGENTS.md`.
All three sessions listed one `/jev` and one `/jev-status`. See [the smoke notes](tools/README.md#bundled-skill-discovery)
for commands and local evidence. The packaging change did not alter the runtime or judge.

## Issue 3 task acceptance

See `tools/README.md` for the executed synthetic baseline and fresh native OMP result. The
focused acceptance and lifecycle command passed 489 tests with two pending. The deep code
guard and the standalone TypeScript check for the baseline runner passed. The frozen cohort
does not measure how often production sessions pass acceptance.

## Issue 2 review diagnostics — 2026-11-20

The isolated candidate passed `bun run typecheck` and `bun test` (911 passed, 0 failed, 2 pending).
The native OMP fact-check returned `contradicted` with `correct_claim` for the swapped benchmark
condition. The native editorial review flagged an explicit register violation at sentence scope
and skipped an existing-issue review as out of scope. The final direct benchmark and host logs
are linked in `tools/README.md`. The judge model and confidence floor did not change.

The managed issue-acceptance skill loaded in a fresh OMP process and separated an observed
failure from an unsupported cause and remedy. It is installed locally; the tracker is unchanged.

## Compact user output — 2026-11-17

The controller uses the host's injected `Text` component for compact tool results, mode messages,
automatic action/acceptance diagnostics and status. Expanded views retain complete text, including
results beyond the evidence-excerpt limit. Model content, structured diagnostics and delivery
options remain intact. The strict adapter forwards presentation capabilities; its control tool
and wake messages also render compactly. No host setting or dependency was added.

Observed verification:

- `bun test tests/controller.test.ts tests/state.test.ts tests/controllerLifecycle.test.ts tests/autonomy.test.ts`:
  161 passed, 0 failed, 881 assertions.
- `guard.py --deep` over the six changed TypeScript files: clean; TypeScript passed.
  Prettier and ESLint were skipped because the repository has no configuration for them.
- A fresh real OMP terminal loaded a disposable probe extension and displayed all five ordinary
  custom-message types without leaking full diagnostic text into collapsed output. Native `Text`
  wrapped at 32 and 80 columns; expanded tools/messages preserved the complete originals.
  Evidence: `/tmp/jev-output-native-proof.json`. The probe source was removed.

This verifies presentation, not production-judge accuracy or full strict-run acceptance.
Restart an already-loaded OMP host to pick up the changed registration.

## Lean workflow and owner-facing configuration — 2026-11-18

The ordinary default is short and task-sensitive: register the objective, check the derived
requirements before a change, then validate one observed outcome before final delivery. Plan,
architecture, background per-action and automatic completion-acceptance checks are opt-in by making
and approving a plan; those tools remain callable outside that path. Tool results and structured
diagnostics remain the model's record.

Mode, action and acceptance transcript messages use `nextTurn` with `triggerTurn: false` and
are stripped from provider context. Completion status uses the host UI directly while the
interactive session is still busy, so it is visible without queuing another turn. `/jev-status`
still exposes the detailed transcript card. During a busy mode change its mode-only instruction
may enter provider context at the next natural turn boundary. Configuration problems go only to
the owner's UI with their exact text; session start sends no `jev.config` message.

`bun test` passed 935 tests with 6,086 assertions. Two named scenarios remain pending: native plan
mode and ordinary persistence across restart. The scenario runner rejects any other unimplemented
scenario. The deterministic diagnostic smoke verified that a negative result and a judge outage
remain advisory (`/tmp/jev-live-smoke-ncYoOt`). A native OMP session showed one collapsed row per
mounted Jev call and the full result after expanding (`/tmp/jev-native-card-final-dNWfN0`).

Notification regression: OMP 18.22.2 reproduced an extra assistant reply with the pre-release
default delivery. With non-waking transcript delivery alone, the extra reply was gone but the
automatic status was not visible. The busy-session UI path showed status and both simulated
unavailable acceptance notices with exactly one assistant reply. Terminal and transcript evidence:
`/tmp/jev-notice-proof-USuhMa` and `/tmp/jev-notice-fixed-RpUuul`. The controller and scenario
regression run passed 353 tests with two existing pending scenarios.

The published `v2.3.0` tree (`780be058135d57046ca7ef21cc7247891a3f7699`) passed
`bun install --frozen-lockfile`, `bun run typecheck`, and `bun test` (892 passed, two pending).
`bun tools/live-smoke.ts direct --scenario diagnostics` passed in the same clean snapshot.
Local evidence: `/tmp/jevstice-2.3.0-tVlMz7/test.log` and `/tmp/jev-live-smoke-tlpfnt`.

The frozen DeepSeek Flash comparison delivered four of four tasks in each arm and met all 24
independently checked requirements in each arm. The revised arm used four explicit diagnostic
calls versus 45 and averaged 13.6 seconds versus 77.6. It skipped both checks in the two slug trials;
the two range outcome checks remained inconclusive. These trials show less diagnostic work with
no measured drop in delivery or quality, not a quality gain or universal uptake.
Evidence: `evidence/workflow-comparison/final-20261118T075334Z/run/summary.json`.

## Anti-slop protocols — 2026-11-17

`jev_anti_slop` now exposes Russian and English numbered editing protocols through its canonical
catalog and normal review results. Four independent built-in checks cover symbols, wording,
syntax and coherence in addition to supplied rules. New findings include the affected quotation
and a correction instruction. The executor still edits the text, and findings remain diagnostic.

Recognized Russian and English submissions accept `rules: []`; other languages need explicit rules.
Assertion-free instructions accept `claims: []` without inventing a claim. Empty claim lists do
not verify factual assertions omitted from a submission. The protocols preserve uncertainty,
negation, exact names, quotations, code and technical notation.

Observed evidence at `/tmp/jev-antislop-final-0ucPiC`:

- `bun test tests/anti-slop.test.ts tests/activities.test.ts tests/controller.test.ts`:
  197 pass, 0 fail, 979 assertions.
- `bun test tests/scenarios/run.test.ts --test-name-pattern 'jev_anti_slop|jev_diagnostics'`:
  54 pass, 0 fail, 726 assertions; unrelated scenarios were filtered out.
- Deep code guard checked nine changed TypeScript files with no findings; the final fixture
  correction also passed the deep guard. TypeScript ran; formatter and linter channels were
  skipped because this checkout has no corresponding configuration.
- Production-judge Russian and English noisy examples produced quoted style findings; some
  checks were inconclusive, so neither noisy example was recorded as clean.
- Both clean instruction samples received clean production-judge reviews.
- Both protected-quotation samples received no style finding, but their meta-text checks were
  inconclusive. They are not clean-review evidence.
- Two isolated real OMP sessions using `deepseek/deepseek-flash` with low thinking exited 0,
  removed the filler and decorative symbols, submitted the revised exact Russian/English text
  through the native tool route, and received clean reviews.

The earlier probe at `/tmp/jev-antislop-protocol-WY39Os` exposed ambiguity around imperative
sentences and a single instruction being compared with its own occurrence. The syntax rules
now allow implied-subject imperatives; relevance excludes self-comparison and review declarations.
An unsupported-language selector regression also failed before inherited object properties were
excluded and passed afterward. These targeted results do not prove that every weaker model will
follow the protocol or that every judge answer will settle. Existing OMP processes need restarting
to load the new catalog and code.

The task's manual course check was inconclusive (`on_course`, confidence 0.56), not an approval
or a proven deviation. Several background action checks were also inconclusive. Developer review
was inconclusive at confidence 0.13 and established no defect. Those diagnostics are retained
separately from the observed execution results.

## Superseded features and unfinished claims

- **Obsolete:** the two-phase `jev_consult mode: "recovery"` (`repair` authorizes one exact action,
  `resolve` clears a finding), repair permits, refusal holds that block consequential work, and the
  duplicate/replay machinery built around them. Definitions may still exist in source coordinates
  until the owning code change lands; the public contract no longer exposes or promises them.
- **Removed:** `/jev-continue`, `/jev-waive`, approval-message overrides such as `аппрув`, and
  instructions to wait for an owner override or for checks to pass.
- **Unfinished:** the earlier release demos and whole-task acceptance are not current passing
  results. The 2026-11-14 two-phase recovery probe and the earlier below-floor recovery are prior
  contracts, retained only as history. The 2.1.0 release carried an optional autonomy module whose
  full acceptance was open then and remains open now. Do not describe any of these runs as evidence
  for the diagnostic contract, release readiness or full autonomy acceptance.

## Current public interface

- Twelve ordinary tools: `jev_triage`, `jev_search_relevance`, `jev_requirements`,
  `jev_plan_review`, `jev_consult` (choice/score/boolean only), `jev_context`, `jev_course_check`,
  `jev_acceptance`, `jev_review`, `jev_reaim`, `jev_text_review`, `jev_anti_slop`.
- Owner commands: `/jev` (report, `off`, `on`), `/jev-status`. The session switch changes checks
  only, writes no configuration, and changes no host permission.
- Every Jev tool result carries `details.diagnostics` with `checks` and `work`, each carrying
  `passed`, `failed`, `inconclusive`, `unavailable` and `not_checked`. A consequential tool result
  starts as `not_checked`; an asynchronous effect still pending remains `not_checked`. The status
  summary reports both groups and the current-revision business and architecture acceptance
  separately.
- Configuration: `antiSlop.mode` (`off`, `advisory`) and `billing.*`. Older `gates.*`,
  `courseCheck.*` and `antiSlop.mode: "enforce"` keys are obsolete: unknown keys are ignored, and an
  `enforce` value falls back to `advisory` with a named problem.

## Observed verification — 2026-11-15

- `bun test`: **530 passed, 0 failed, 2352 assertions, 20 files**, after the acceptance
  evidence-basis change and the diagnostic result contract.
- Twelve per-tool recordings exist under `demos/tools/` (GIF, tape, frames, raw event stream, model
  identity, outcome); `jev_reaim` is recorded through a two-message RPC session. Long recordings skip
  idle frames; the evidence keeps the real timeline.
- `bun run typecheck --noUnusedLocals --noUnusedParameters`: passed on the current source.
- `code-guard --deep src autonomy tests tools`: clean TypeScript analysis; formatter and linter
  channels skipped because no corresponding configuration exists.
- Acceptance now requires literal basis evidence: `execution_evidence` and `code_evidence` at the
  plan level, plus a selected execution and code evidence item per plan topic, with a missing or
  below-floor basis reported as `unresolved` instead of inferred. The four FR-26 regressions failed
  before the change and pass after it.
- A negative diagnostic is a normal tool result carrying a "diagnostic only" note; only a malformed
  local submission is a tool error. The recorded outcomes, counts and any hold are unchanged.
- A follow-up that adds work retains the unaffected approved requirements without re-judging them,
  filters the plan draft to them and reopens review; `jev_reaim` refuses a phrase that merely occurs
  inside an older owner message before any judge call.
- The normative Gherkin files live in `scenarios/`. `tests/scenarios/` parses them and turns every
  scenario into a test: a scenario whose steps are all defined runs against production code, and any
  other scenario is reported as `todo`, never as a pass. Steps are feature-scoped, so the same
  sentence may mean different things in two files. Executable so far: `jev_reaim` 11/11,
  `jev_triage` 14/14 (this file found a real defect: `inspect …` was read as judged, now quiet),
  `jev_consult` 18/18, `jev_context` 18/18, `jev_search_relevance` 11/11, `jev_review` 14/14,
  `jev_text_review` 15/15, `jev_requirements` 11/11, `jev_plan_review` 17/18 (the host plan-mode
  hook does not exist), `jev_course_check` 11/11, `jev_acceptance` 21/21, `jev_diagnostics` 25/25,
  `jev_session_mode` 12/12, `jev_configuration` 25/25, `jev_anti_slop` 28/28, `jev_autonomy` 27/27.
  The full suite is 825 pass, 0 fail, 2 todo, 5354 assertions.
- FR-42 retention is now implemented: an amendment keeps an already-accepted outline step and section
  for every unaffected requirement and drops only the dependent ones (`src/activities.ts` amend
  branch); its scenario runs (owner follow-up 15 pass, 1 todo) and the regression failed before the
  change.
- The autonomy scenarios now run for real: the supervisor and strict runtime are exercised under
  observed systemd user scopes, with bounded waits and cleanup (0 leftover scopes or processes).
- Two `todo` scenarios remain, both real gaps: one owner-follow-up scenario needs durable session
  restore (ordinary state is a per-session in-memory map), and one plan-review scenario needs a host
  plan-mode boundary — the installed OMP extension event union exposes no plan-mode event. The second
  is a host capability gap, not a test stub.
- `tools/review-scenarios.ts` asks the judge about one scenario at a time, with the cited requirement
  and an implementation excerpt, and records the verdict in `scenarios/reviews.json`; unchanged
  scenarios are not paid for twice. The triage verdicts so far are mixed (3 approved, the rest
  flagged), so per-scenario judge agreement is not claimed.
- Ordinary controller regressions cover an approved plan followed by a negative course check,
  missing planning context, judge outages, an unresolved judge promise, independent context reads,
  continued project calls and completion, and truthful diagnostic counts.

- Strict targeted coverage preserves root/ownership/manifest checks, out-of-root script-symlink
  rejection, intent identity and pending-effect reconciliation while removing Jev vetoes.
- Deterministic negative/outage smoke passed at `/tmp/jev-live-smoke-BuklYu`: two failed checks
  remained failed, outages remained unavailable, and subsequent writes and completion proceeded.
- Production-judge direct workflow passed at `/tmp/jev-live-smoke-cFesXK`: 12 judge calls and
  both acceptance aspects passed for the disposable slug example, not for this whole project.
- Native OMP 18.20.2 with `deepseek/deepseek-flash` passed the workflow smoke at
  `/tmp/jev-live-smoke-a763ON`, exit 0, with native calls and typed diagnostic records.
- Native command inspection found `/jev` and `/jev-status`, no continuation/waiver command,
  and accepted the status command locally with zero model turns and no extension errors
  (`/tmp/jev-native-diagnostics-lMUR9G.jsonl`).

The background-finding race is fixed: an unrelated diagnostic finding no longer participates in
the task/approval staleness comparison. Its regression failed before the correction and passed
afterward; the smoke deliberately overlaps background and foreground checks without a wait or retry.
Genuine task, revision, owner input, approval and artifact changes still invalidate stale answers.

Evidence paths above are local machine artifacts, not portable release assets.

## Remaining scope

- Full revised strict-supervisor real-host startup/completion/cancellation/crash coverage remains
  unproved. Deterministic tests do not replace those deployment scenarios.
- The matched 3D-game comparison was rebuilt with a style-pinned prompt and a 15-minute cap:
  both runs exited 0 (397 s without the addon, 613 s with it), both artifacts passed the browser
  checks, and the addon's ship matched the requested cone while the baseline drew a disc. The UI
  comparison retains its earlier 300-second pair. Neither is a benchmark.
- All twelve tools have a rendered GIF under `demos/tools/` plus the tape, three frames, the sanitized
  event stream, the exact model identity and the outcome. `jev_reaim` is recorded through a
  two-message RPC session; the driver sends the second owner message as `steer` and waits for the real
  turn boundaries.
- `docs/presale-reddit.md` and `docs/presale-twitter.md` are the release drafts. They are English,
  cite the observed results above and claim no measured advantage.
- No current Jev whole-project acceptance, commit, tag or publication is claimed.
- Existing loaded hosts need a restart to load changed hooks, tool schemas and injected guidance.
  Old global/user-authored instructions may still prescribe the superseded workflow; Jev findings
  themselves are diagnostic, not a reason to ask for continuation.

---

# Historical record — 2026-11-14 (superseded, retained)

> The record below describes the earlier blocking-recovery contract and the state observed then. It
> is retained for audit history. It is not current behavior, not a current verification result, and
> not evidence that the diagnostic contract passed. Its repair-permit feature is obsolete and the
> release demos it mentions remain unfinished.

## 2026-11-14 session record

## Final state of this session

- **Observed at the last run:** `bun test` 567 pass / 0 fail / 2582 assertions / 18 files; `bun run typecheck --noUnusedLocals --noUnusedParameters` clean; code-guard deep check clean on the changed files.
- **Recovery deadlocks fixed and regression-proven:** inconclusive action preflights no longer block their own corrected resubmission (`src/gates.ts`); duplicate identity no longer changes when the refusal creates its hold (`src/activities.ts`); resolution retires only the exact refused submission (`src/state.ts`); failed completion caches and below-floor defect classifications were already corrected earlier in the session.
- **Still open:** plan steps s2 (strict runtime), s3 (routes and async), s4 (plans and owner authority), s5 (confidence, evidence, freshness), s6 (evidence inspection), plus the two interrupted static scenario audits and full real-host validation. The findings are recorded below with anchors; none is approved.
- **Deadlock diagnosis:** `local://jev-deadlock-fix.md` (superseded by the applied gate fix, kept for the second gap: `repair` asks "what does this correct" for an unexecuted action).
- The owner disabled Jevstice for the session before the final fixes, so those edits and this record were made outside Jev judgment; the open finding was left OPEN, never reported as approved.


## Stop condition and owner intent

The owner ended the session because time ran out and requested this written record. Do not treat this handoff as implementation acceptance or permission to bypass Jev.

The requested outcome is a reliable addon: a passed check enables its promised next transition; a failed check permits substantive diagnosis and correction until approval, without stale-refusal deadlocks, unsafe overrides, lower approval floors or repeated identical paid judgments. The owner additionally requested one parallel Sol agent per tool, English normative Gherkin scenarios in `scenarios`, followed by code/logic audits, especially for mistakes by inexpensive executor models.

## Results actually obtained

### Implemented, not yet committed in this follow-up

- Resolved action-preflight findings retire matching-boundary duplicate-refusal records, retaining history/counts. Identical action material is judged again; a fresh refusal still blocks execution. Changes: `src/state.ts`, `tests/controller.test.ts`.
- Explicit and interval course checks no longer classify below-floor `off_course` answers as proven defects. Developer reviews and completion classification also distinguish reliable defects from uncertainty. Changes: `src/activities.ts`, `tests/activities.test.ts`.
- Resolving a completion finding clears its failed completion and stop caches. The next stop can reevaluate the unchanged work revision without a pointless project mutation. Changes: `src/state.ts`, `tests/controller.test.ts`.
- The production recovery smoke now checks identical refused-action replay at the unchanged revision after exact repair admission, requiring a new actual judge call and respecting its fresh refusal. Changes: `tools/live-smoke.ts`.
- `CHANGELOG.md` records these fixes and their verification.

**Important limitation:** refusal retirement still matches raw boundary names and marks the whole matching boundary. It does not yet bind every resolved workflow finding to an exact submission boundary plus digest. The broader audit found tool-name/ledger-name mismatches. Do not describe the current fix as solving every recovery cache.

### Observed verification

| Check | Observed result | Scope |
|---|---|---|
| Full `bun test` | 564 pass, 0 fail, 2571 assertions, 17 files | Existing suite plus current regressions; not proof of all invariants |
| `bun run typecheck --noUnusedLocals --noUnusedParameters` | Passed | Current TypeScript source |
| Code-guard deep check | Clean on edited code paths | Includes no-emit checking; no formatter/linter config exists |
| Targeted controller recovery checks | 3 pass, 0 fail | Fresh positive/negative action judgments and resolved completion |
| Production Jev direct recovery smoke | Passed: `/tmp/jev-live-smoke-CwwYWN` | Real judge, exact repair, unchanged-revision replay, acceptance/completion; direct mode uses an in-process host harness, not a real OMP process |

The completion-cache regression failed before its fix and passed afterward. Earlier action-replay and confidence-classification regressions also failed before correction. Raw final suite/typecheck output is retained as `artifact://93` in this session.

No new commit or push was made for this follow-up. The previously completed owner-authorized commit/push was `83cb9d6ca9602d8c724d4b72eb95c4412a5d68db` on `origin/main`; that is an earlier checkpoint, not these latest edits. Do not discard existing work to recreate it.

The original separate running ai-wizard/together session was not resumed or proven repaired in place. An already loaded OMP process does not hot-replace this extension: restart/reload is required to use changed hooks and schemas. Do not silently launch another competing project writer.

## Normative Gherkin artifacts

> **Historical snapshot.** The counts and "no runner" status below describe the pre-runner audit and
> are retained unchanged. The current suite executes every scenario in
> `tests/scenarios/run.test.ts`; missing steps fail unless the two allowlisted unimplemented cases
> remain, and a supported allowlist entry fails the contract.

Thirteen Sol agents were launched in parallel, one for each ordinary Jev tool plus the optional strict control tool. Their scenarios describe intended behavior, not a transcription of implementation. Each file contains source references and an `Implementation audit` comment section separating static implementation, static discrepancies and unverified behavior.

At the stop snapshot there were **13 files and 332 Scenario/Scenario Outline definitions**; Examples rows are not counted separately:

| File under `scenarios/` | Definitions | Agent audit handoff |
|---|---:|---|
| `jev_triage.feature` | 23 | Completed |
| `jev_requirements.feature` | 26 | Cancelled at owner stop; finish/reconcile audit |
| `jev_plan_review.feature` | 28 | Cancelled at owner stop; finish/reconcile audit |
| `jev_consult.feature` | 29 | Completed, including corrected strict-repair classification |
| `jev_context.feature` | 25 | Completed |
| `jev_course_check.feature` | 26 | Completed |
| `jev_acceptance.feature` | 25 | Completed |
| `jev_review.feature` | 21 | Completed |
| `jev_text_review.feature` | 24 | Completed |
| `jev_anti_slop.feature` | 32 | Completed |
| `jev_reaim.feature` | 20 | Completed |
| `jev_search_relevance.feature` | 22 | Completed |
| `jev_autonomy.feature` | 31 | Completed |

The files are saved, but **no Gherkin parser validation or scenario execution was performed**. There are no added Cucumber step definitions or runner. Static audit findings are not failing runtime reproductions. Some findings overlap across files; do not count every `DEFECT_STATIC` mention as a distinct bug. Inspect current source before adopting any stronger contract inferred by an agent.

Task model routing was temporarily changed to launch the requested Sol workers, then restored to its original session values. No persistent routing change was saved. Unfinished requirements/plan workers were cancelled; other workers were told to stop. Do not wait for them on resume.

## Remaining work — priority order

The following are open static findings unless explicitly identified as fixed above. The per-tool feature audits contain fuller producer-to-consumer anchors and evidence gaps.

### 1. Repair the shared refusal/recovery state machine

- Bind each refusal-backed finding to its exact submission ledger boundary and digest. Controller holds commonly use `jev_requirements`, `jev_review`, `jev_text_review`, `jev_search_relevance`, `jev_plan_review`; ledger rows use `requirements`, `review`, `text`, `search`, `plan:outline`, `plan:detail:<id>`, `plan:finalize`. `clearResolvedHold` currently cannot retire those mismatched rows. See `src/controller.ts:698-701`, `src/state.ts:440-454`, `src/activities.ts` refusal producers.
- Make refusal identity stable against the act of recording a hold. Default `submitToJudge` hashes `material.heldFinding`; the first refusal creates a hold afterward, so an identical first replay obtains a new digest and paid judgment. Diagnostic, requirements, review, text, search and triage audits trace this. Preserve genuinely independent questions and substantive new evidence; do not solve it by clearing all caches.
- Retire only the exact resolved submission, preserving unrelated refusals even at the same boundary. Add controller-level regressions, not only direct activity tests that never create controller holds.
- Explicit course checks and anti-slop have missing refusal-ledger recording paths. Distinguish local invalid input, transport outage, uncertain judgment and reliable negative judgment before deciding what is cached.
- `askJudge` detects stale context but returns an unusable outcome; callers commonly convert it to `unavailable`, and `recordRecovery` can manufacture a current hold. Preserve stale classification end to end. Relevant anchors: `src/activities.ts:442-464`, caller `unusable(...)` paths, `src/controller.ts:701`, `src/state.ts:331-335`.
- Serialize or otherwise atomically consume exact repair authority through final admission. The consult audit traces two overlapping admissions obtaining repair-derived approval before the first consumes it; after that first action-preflight hold is retired, the second can proceed without its own fresh judgment. Static interleaving only; add a deterministic concurrent regression.

### 2. Restore strict recovery and nonterminal completion

- `autonomy/runtime.ts:1331-1333` unconditionally rejects standing holds before shared exact-repair recognition; `admit` repeats that check at `1755-1758`. Allow only a valid exact repair to reach all remaining strict authority/judgment/intent checks; retain single-use and freshness constraints.
- Strict stop can judge completion while a hold stands, then attempt a completed transaction. `autonomy/store.ts:1092` correctly rejects it, but `runtime.commit:838-840` closes admission permanently, including recovery. Detect the expected held prerequisite before completion/commit and keep recovery available. Stop path: `runtime.ts:2447-2524`.
- Executed reconciliation updates actions/checkpoint/pending but not current dependency bindings/artifacts (`runtime.ts:3191-3235`). The next `judgeFor` can reject already-reconciled bytes as changed dependencies (`1461-1464`). Rebind observed current bytes and invalidate affected approvals within the settlement transaction.
- Oversized artifact rejection can permanently close admission without the promised durable resource wait (`store.ts:2070-2075`, runtime commit error path). Reproduce before changing behavior.

### 3. Fix tool-route equivalence and asynchronous effects

- Ordinary `NON_MUTATING_DEVICES` omits `jev_anti_slop` although the direct tool is read-only (`src/gates.ts:193-204`). Routed review can advance revision and invalidate itself immediately. Test actual `tool_call -> tool execution -> tool_result` behavior under enforced delivery.
- Strict `SAFE_DEVICES` omits `jev_context`: direct context inspection is allowed, the documented write-device route is refused (`autonomy/runtime.ts:81-94,1195-1200,1313-1315`).
- Held-tool routing checks run before logical route normalization in some paths. Verify all twelve ordinary tools and strict control through the installed host, not by table inspection alone.
- Ordinary async start is recorded as successful completion; the controller does not settle later native `async-result` delivery. Pending jobs may mutate/fail after acceptance without invalidation (`src/controller.ts:996-1013`). Track exact pending job identity, consume terminal receipts and record actual revision/failure consequences. Strict async handling is separate and must not regress.

### 4. Make proposal/handoff and owner changes preserve authority

- Historical plan/propose exhaustion is checked before current approved plan admission (`src/gates.ts:1159-1170`), potentially blocking a corrected approved artifact forever. Counts remain diagnostic.
- Proposal/handoff can omit an unresolved finding/refusal history when restoring task/plan into a new session. Either hold execution handoff or preserve governing unresolved state; do not manufacture owner continuation (`src/controller.ts:455-478,864-870`).
- Cached handoffs survive re-aim and may restore old task/approvals after a later session switch. Verify real host approve-and-execute versus ordinary clear semantics; do not assume every `reason: new` is approval.
- Re-aim accepts historical owner substrings without requiring a current classified replacement (`src/activities.ts:670-685`). Existing holds can prevent queued authentic owner changes from being classified because gates run before `updateOwner`. Preserve clarification/addition versus replacement semantics.
- Plan negative stage responses may omit `approved:false`, so wrapper failure detection does not record the promised finding. Finish the cancelled plan audit before redesigning stage outcomes.

### 5. Close confidence, evidence and exact-content gaps

- Triage can treat uncertain external classification as internal and omit uncertain topics (`src/activities.ts:901,911`); enforced external checks can therefore be skipped. Validate raw topic/candidate input rather than silently dropping malformed entries.
- Anti-slop below-floor required checks can yield a nominally complete review without proof; result prose can contradict advisory mode or overstate delivery permission. Enforced review at revision zero and uncertain external-delivery classification also need regressions. See `scenarios/jev_anti_slop.feature`.
- Text review/anti-slop/search use trimming helpers on material whose contract promises verbatim preservation. Verify intended exact-content semantics and preserve original submitted text/rules/reasons where required. Text review also lacks the documented artifact-size bound.
- Review/acceptance evidence checks may validate labels rather than required changed-code and observed-command-output content. Do not invent judge explanations: the SDK returns typed answers, not free prose. Treat fabricated-evidence resistance and prompt injection as unverified until exercised.
- Ordinary consultations/acceptance/course checks need post-answer approved-artifact byte freshness checks, not only pre-judge readback. Malformed UTF-8/BOM normalization versus literal-byte approval also needs a precisely bounded contract/reproduction, not an assumed defect claim.
- Manual course checks lack the automatic check's in-flight completion guard; completion may use a cached pass or a queued completion after the manual failure without rereading the hold. Initial course findings also omit full submitted evidence/original result.

### 6. Keep evidence inspection usable during failures

- Context inspection shares the judge serialization queue, so it can wait behind a pending judgment.
- `prepareContext` enumerates the archive before context reads; one corrupt unrelated record can block valid reads and original-finding retrieval (`src/controller.ts:319,695`; `src/context.ts:340-343`).
- Provenance wording describes selected earlier-task/owner records as approved for the current task (`src/activities.ts:405-406`); archive provenance is not present-task approval or permission. Keep authentic old evidence inspectable without overstating its authority.
- Separate explicit documented contracts from inferred strengthening: accepting an unused list argument, purpose/audience group binding and reverse evidence-kind restrictions require careful source review, not automatic scope expansion.

## Resume procedure

1. Read this handoff, current source and the relevant `.feature` audit; preserve existing uncommitted edits. Do not repeat the old test audit or reread past sessions wholesale.
2. Finish/reconcile the requirements and plan static audits; validate all feature syntax with an official Gherkin parser in an isolated environment. No dependency has been added for this.
3. Deduplicate shared findings. Reproduce the highest-priority consumer-visible failure in existing Bun controller/runtime harnesses before implementing its minimal fix. Passing old tests do not refute a new demonstrated failure.
4. Exercise actual production Jev and real OMP native/device routes for the repaired transitions. A real judge with an in-process fake host is not a full real-host test. Never retry unchanged uncertain judgments to obtain a favorable answer.
5. Run the narrow regression after each fix, then integrated tests/typecheck/code guard once at the end. Record observed outputs and remaining gaps; never equate owner continuation, counts or an open finding with approval.
6. Only report whole-addon reliability/acceptance if evidence covers it. Current work has **not** proved all invariants, full autonomy acceptance or guaranteed freedom from future deadlocks.

## 2026-12-11 - native integration and obstruction pass (uncommitted, version staged 2.5.0)

Commands and literal results:

- `bun test`: `1163 pass`, `0 fail`, `3 skip`, `2 todo`, `6988 expect() calls`, `Ran 1168 tests across 42 files`.
- `bun run typecheck`: `$ tsc --noEmit`, no diagnostics.
- `bun tools/live-smoke.ts direct --scenario diagnostics`: `PASS direct diagnostics: negative verdict and outage stayed truthful while work continued. Evidence: /tmp/jev-live-smoke-rl8hkT`.
- `bun tools/live-smoke.ts host --scenario workflow --model minimax-code/MiniMax-M4 --max-time 200`: `FAIL host workflow: host smoke failed: - the workflow never ran the bun test command. Evidence: /tmp/jev-live-smoke-KcSZ2Y`. The earlier cause (`jev_triage details.needsDevelopment was never true`) is fixed by the registered-task replay; the remaining cause is not diagnosed.
- Real-host capture (omp 19.4.11, local capture provider, tiktoken cl100k): subagent start scout `26982 -> 6904`, swarm-worker `17446 -> 7099`, swarm-scout `15683 -> 6218`; main start `33026 -> 19888` after the addon and prompt trims. Addon footprint in the main prompt: `+1006` tokens (system `+933`, tools `+73`) against the same session without the extension.
- Recorded failure classes over the last 14 days (session scan): jev_requirements 23 errors, all "a non-empty owner request is required when no ordinary objective has been captured"; jev_fact_check 17 errors, 15 of them the quote/statement/excerpt rule; jev_anti_slop 15 errors, 13 of them the caller-supplied digest and evidence kind; jev_consult 3 errors, all an invalid context source id.

Not verified: the host workflow smoke still fails; no strict-autonomy run; no release tag, commit or publish.

## 2026-12-11 - host smoke failure diagnosis (no code change)

`bun tools/live-smoke.ts host --scenario workflow --model minimax-code/MiniMax-M4 --max-time 200` failed with
`the workflow never ran the bun test command`. `bun tools/live-smoke.ts verify-existing --out /tmp/jev-live-smoke-KcSZ2Y --scenario workflow`
reproduces it: `"events": 1225, "pass": false, "problems": ["the workflow never ran the bun test command"]`.

Cause, read from `/tmp/jev-live-smoke-KcSZ2Y/omp-events.jsonl`: the run executed the expected command ten times as
`bun test tests/slug.test.ts 2>&1; echo "exit=$?"` and `bun test tests/slug.test.ts; echo "exit=$?"`, and zero times as the
exact string. `tools/live-smoke.ts` accepts only `command.trim().replace(/\s+/g, " ") === expectedCommand`, so no run
matched. The module was written after the plan review, so the earlier check passed.

This is the oracle's exact-match rule against a model that appends an exit echo, not an addon defect. The earlier cause
(`jev_triage details.needsDevelopment was never true`) was the automatic triage and is fixed by the registered-task replay.
Relaxing the oracle is an owner decision and was not made here.

## 2026-12-11 - requirements request binding and post-change obstruction numbers

- `bun test`: `1164 pass`, `0 fail`, `3 skip`, `2 todo`, `6993 expect() calls`. `bun run typecheck`: no diagnostics.
- `bun tools/live-smoke.ts direct --scenario diagnostics`: see the literal result recorded in `tools/README.md`.
- Recorded class fixed: `jev_requirements` with a `request` that differs from the captured owner message before a task is
  registered (9 occurrences in the last 14 days). The captured message is used and the result says so; a request registered by
  triage still cannot be replaced (FR-34).
- Obstruction measurement over sessions: last 14 days `2349` Jev results with `147` invalid-input results; since the first code
  edit today (`2026-12-11 14:00`) `41` Jev results with `0` invalid-input results from actual calls - the two textual matches in
  that window are this session's own analysis output quoting the earlier errors.

## 2026-12-11 - automatic chain verification

- Added `tests/controller.test.ts` case "completion review runs without the agent calling triage, requirements or acceptance":
  a judged prompt, one `turn_end` (automatic triage), two consequential results and `session_stop` publish a `jev.acceptance`
  record with no agent-initiated Jev call.
- `bun test`: `1165 pass`, `0 fail`, `3 skip`, `2 todo`, `6995 expect() calls`. `bun run typecheck`: no diagnostics.
- No `src/` change since the last live direct smoke (`PASS`, `/tmp/jev-live-smoke-P302qK`).

## 2026-12-11 - automatic paths spend no judge call when nothing can change

The automatic chain test now asserts `calls` has exactly one entry after `session_stop`: the automatic triage. The completion
review publishes its `jev.acceptance` record as a prerequisite and asks the judge nothing, because no approved requirements belong
to the registered task. `bun test`: `1165 pass`, `0 fail`, `6996 expect() calls`; `bun run typecheck`: no diagnostics.

## 2026-12-11 - host smoke on openai-codex/gpt-6-luna

`bun tools/live-smoke.ts host --scenario workflow --model openai-codex/gpt-6-luna --max-time 240`:
`FAIL host workflow: host smoke failed: - the pre-plan write to 'src/slug.ts' never executed - the workflow never wrote src/slug.ts
after the plan review - the workflow never ran the bun test command. Evidence: /tmp/jev-live-smoke-HHS4zP`.

The evidence holds ten Jev results and none is an error: requirements approved (coverage 0.93, items 0.98 and 0.99), the triage
replay for the automatically registered task, plan outline approved, three step details approved, finalize approved (0.95), and a
business acceptance that reports the submitted evidence does not establish every plan topic. The addon did not obstruct; the model
performed the Jev workflow and none of the implementation the scenario checks.

## 2026-12-11 - matched A/B on openai-codex/gpt-6-luna (throwaway runner)

The repo's `tools/workflow-comparison.ts` cannot authenticate a Codex model: it starts every run with a fresh
`PI_CODING_AGENT_DIR` and passes only `DEEPSEEK_API_KEY`. A throwaway runner in `/tmp` therefore ran the same two tasks
(`slug`, `ranges`) through native `omp -p --mode json --no-extensions -e <extension>/src/index.ts --no-context-files --no-rules
--no-skills --no-lsp --model openai-codex/gpt-6-luna --thinking low --no-title --auto-approve --max-time 300 --no-session`
in a fresh workspace per run, once per arm and task, three repeats, with the user's real agent directory. Requirements were
checked independently against the workspace files with `bun -e` probes and `bun test`. The baseline arm is `git archive HEAD`
(v2.4.1, pre-edit); the candidate arm is this checkout. The runner was deleted after the run; it is not part of the repo.

| Arm | slug | ranges | Runs that delivered |
| --- | --- | --- | --- |
| baseline (v2.4.1) | 0/1, 4/5, 4/5 | 7/7, 7/7, 7/7 | 5 of 6 |
| candidate (this checkout) | 4/5, 4/5, 4/5 | 7/7, 7/7, 7/7 | 6 of 6 |

The failed `slug` requirement is the non-ASCII case in every run of both arms that produced a module. Three repeats on one model
and two tasks show the candidate does not obstruct delivery and did not lose a run; they do not establish a quality gain.

## 2026-12-11 - repo comparison tool on openai-codex/gpt-6-luna

`bun tools/workflow-comparison.ts --arm both --agent-dir host --model openai-codex/gpt-6-luna --thinking low --repeats 1
--max-time 300 --out evidence/workflow-comparison/run-20261211-gpt6luna`

Matched cohort of 2 pairs, every run included (`excludedRuns: {}`):

| Arm | Runs | Delivered | Requirements | Diagnostic calls | Mean seconds |
| --- | ---: | ---: | ---: | ---: | ---: |
| baseline (archived baseline extension) | 2 | 2 | 12/12 | 10 (5 per run) | 56.1 |
| candidate (this checkout) | 2 | 2 | 12/12 | 4 (2 per run) | 36.0 |

Deltas: requirements 0, delivered 0, diagnostic calls -6, mean seconds -20.1. One repeat on one model and two tasks, and both
arms passed every requirement, so this shows equal delivery with fewer judge calls and less wall time, not a quality gain.
