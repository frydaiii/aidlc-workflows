# Question Rendering — Antigravity CLI harness annex

This file defines how THIS harness renders the structured questions that
`{{HARNESS_DIR}}/aidlc-common/protocols/stage-protocol.md` section "Structured questions" requires.
The protocol and stage files are harness-neutral: they say *present a
structured question* and carry a fenced ` ```question ` spec block. This annex
is the one place that binds that contract to a concrete mechanism.

## Never echo the spec (non-negotiable)

A ` ```question ` fenced block is **INPUT to the `ask_question` tool, never
output to render**. The orchestrator MUST translate every ` ```question ` spec
into an actual `ask_question` tool call, and MUST NEVER echo, print, paste,
or "quote back" the fenced block, or any of its field lines (`prompt:`,
`header:`, `multiSelect:`, `options:`, `label:`, `description:`), into the chat
transcript. The user must never see the raw fence; they see only the native
`ask_question` prompt.

Echoing the fence as literal text is a **protocol violation**, not a stylistic
choice. It:

- produces a non-interactive wall of text the user cannot click or select;
- loses the built-in "Other" escape hatch that `ask_question` provides;
- is inconsistent with every correct rendering elsewhere in the same session.

If you find yourself about to write a triple-backtick `question` block into your
reply, STOP: that content belongs inside an `ask_question` tool call, not in
the message body.

This applies to **every** structured-question site, including but not limited to:

- approval gates (every stage completion);
- the questions interaction-mode choice (Guide me / I'll edit the file / Chat),
  when the step asks for it (otherwise say the step's notice and take the
  questions the way it says; stage-protocol.md §3 Step 2);
- the ladder prompt (autonomy mode after the walking skeleton);
- halt-and-ask on Bolt failure (Retry / Skip / Abort);
- consolidated-summary confirmation before artifact generation;
- the section 13 learnings question after a correction (keep for this project, for the team, or not).

## Mechanism

On Antigravity CLI, every structured question renders via the **`ask_question`
tool**: the fenced ` ```question ` spec is the input, the tool call is the
output, never the other way around. Map the spec fields:

| Spec field | `ask_question` field |
|------------|----------------------|
| `prompt` | `questions[i].question` |
| `multiSelect` | `questions[i].is_multi_select` |
| `options[].label` + `options[].description` | `questions[i].options[]` (string: `"<label> — <description>"`, or `"<label>"` when no description; unnumbered, without an explicit `"Other"` entry because `ask_question` adds numbering and `"Other"` automatically) |

Put any recommended choice first, prefixed with `"(Recommended) "` only when
the stage or protocol recommends one; on approval gates, Plan Approval, and
engine-emitted `ask` directives, keep the exact labels verbatim without adding
a recommendation.

Example — this spec:

```question
prompt: "[Stage Name] complete. How would you like to proceed?"
header: Approval
multiSelect: false
options:
  - label: Approve
    description: Continue to [next stage]
  - label: Request Changes
    description: Provide revision feedback
```

renders as:

```
ask_question({
  questions: [{
    question: "[Stage Name] complete. How would you like to proceed?",
    is_multi_select: false,
    options: [
      "Approve — Continue to [next stage]",
      "Request Changes — Provide revision feedback"
    ]
  }]
})
```

## Mandatory consolidated-summary checkpoint

This checkpoint applies only when `directive.ceremony.summary_confirmation === "on"`. When it is `"off"`, generate directly from the answers: no summary-confirmation prompt, confirmation entry, or receipt. Required stage questions and other human decisions, including Plan Approval and the stage approval gate, are unchanged.

After guided or chat file-backed Q&A (and whenever a stage definition requires
it explicitly, such as Requirements Analysis), the stage protocol requires a
separate confirmation before any stage artifact is generated. Append or update
`## Consolidated Summary Confirmation` in the questions file with the summary,
the prompt, both options without A/B file-letter prefixes, and a blank
`[Answer]:` tag, then render the two semantic options through `ask_question`.
Include the summary bullets directly in `question` so the person reads what
they confirm in the picker itself:

```
ask_question({
  questions: [{
    question: "- <each answer, as a summary bullet>\n\nDoes this all look correct before I generate the artifact?",
    is_multi_select: false,
    options: [
      "Looks correct — Generate the artifact from these answers",
      "Request changes — Revise one or more answers before generation"
    ]
  }]
})
```

This is a mandatory human checkpoint, not the stage approval gate. Before
rendering it, run the checkpoint-specific `aidlc-log.ts decision` command from
`SKILL.md`, including the exact `--questions-file` and any `--unit` / `--single`
identity. END THE TURN after presenting it and wait for the user's response.
Then persist `[Answer]: Looks correct` or `[Answer]: Request changes` exactly
and run the matching checkpoint-specific `aidlc-log.ts answer` command. Strip
any source letter, punctuation, and option description before writing:
`[Answer]: A. Looks correct`, `[Answer]: 1. Looks correct`, `[Answer]: A`, and
a self-selected answer are invalid. On Request changes, when their reply
already says what should change, those words are the feedback; otherwise ask
**"What should change?"** and END THE TURN again, and do not update any answer
until that feedback arrives. Then record the feedback, update the affected
answers, reset this tag to blank, and present the consolidated summary again.
Do not generate the artifact until the file contains the human's explicit
`[Answer]: Looks correct` and the receipt command succeeds. Never merge this
checkpoint with the later reviewer, learnings, or approval steps.

## Harness-specific behaviors

- **Approval gate `[next stage]`**: on an approval question, render the
  `Continue to [next stage]` placeholder from the `next_stage` field verbatim
  (e.g. `Continue to NFR Requirements`): the one on the reply that opened the
  gate (`report --result awaiting-approval` or `revised`), which includes any
  plan change made during the stage, else the run-stage directive's. Render
  `Complete workflow` when `next_stage` is null. Never guess the next stage.
- **Approval gate Accept as-is**: that reply, or the step that shows the gate
  again, says whether the gate offers a third option. With
  `accept_as_is: "offered"`, add `Accept as-is` third and name the round from
  `revision_cycle`; with `"next-revision"`, keep two options and add the note
  that it comes after one more revision. Never count the rounds yourself.
- **Option counts**: `ask_question` supports A-E options cleanly (at least 2
  options per question) and adds numbering and `"Other"` automatically — do NOT
  number option strings or add an explicit `"Other"` item to `options`.
  (Questions *files* still end every question with `X. Other (please specify)`
  per protocol §3 — the file format is harness-neutral.)
- **Answer capture**: strip any appended `" — <description>"` when recording
  canonical semantic labels (`Approve`, `Request Changes`, `Looks correct`,
  `Request changes`, `Approve Plan`, etc.), and record any custom `"Other"`
  response verbatim (protocol: never summarize User Input).
- **Non-interactive / headless (`agy -p`)**: `ask_question` requires an
  interactive TUI; in non-interactive runs, gated workflows stop at the first
  human decision, while read-only utilities (`--status`, `--doctor`,
  `--version`) and autonomous Construction work normally.
