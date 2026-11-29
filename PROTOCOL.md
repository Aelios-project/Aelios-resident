# Resident runner protocol: `aelios-runner/1`

The resident implements the cloud side in `src/machine.ts`. The runner lives in
[Aelios-desktop](https://git.dan9.si/Aelios-project/Aelios-desktop/src/branch/main/packages/runner/PROTOCOL.md).
This document records resident extensions. It does not change the runner.

## Capability negotiation

`POST /runner/v1/heartbeat` (under `/r/<id>` for a named resident) accepts the
runner's bearer token and returns:

```json
{
  "ok": true,
  "protocol": "aelios-runner/1",
  "accepts": ["heartbeat.engine", "receipt.ahead", "reason.refused", "reason.token_limit", "reason.no_result", "ask.kind", "job.model", "job.grant"],
  "limits": { "summary": 4000 }
}
```

The runner uses a new field or reason only when its capability name appears in
`accepts`. A response without `accepts` advertises no extensions. The list is
additive; clients must not require an exact match or reject unfamiliar names.
An optional heartbeat `engine` is a 1–40 character name using ASCII letters,
digits and `@._+-`. With `plugin`, it replaces both stored values; without
`plugin`, neither changes. Omitting `engine` while sending `plugin` clears it.

## Work and models

Poll returns `{ "work": null }` or a work object with `workId`, `token`, `thread`,
`kind`, `title` and, except for cancellation, `text`. Work kinds are `job`, `mail`,
`say` and `cancel`. The same claim key returns the same work. The machine alone
chooses its helper, workspace and permission tier.

### `job.model`

When `accepts` contains `job.model`, a runner may use optional top-level `model`
and `family` fields on non-cancellation work. `work.model` comes from the role
card's separate `machineModel` field, the exact id accepted by the helper.
The card's `model` field selects the cloud thread model and is never used as a
machine fallback. `work.family` comes from the optional explicit `family` on the
card, such as `anthropic`, `openai` or `kiro-auto`. Neither is inferred. Both
work fields are absent when the card has no `machineModel`, even if a cloud
model or family is configured. Old runners ignore these fields.

The resident freezes this selection when work is enqueued, including follow-ups
that use the role. Editing or deleting the role later does not change retained
work or claim replay. The thread page shows the most recent non-cancellation
work's requested model beside the machine's current helper and engine, except
when the helper is Kiro (which always uses auto). It is a request, not
confirmation of the model actually used.

Kiro always runs on `auto`. A runner supporting `job.model` must drop a model
request on a Kiro machine and send an `fyi` notice in its final receipt. The
resident preserves that notice as the turn's note. This PR does not implement
that behavior in the separate runner repository.

## Receipts and asks

Receipts use `<workId>:<type>` as their id. Identical replay succeeds as a
duplicate; changed content under that id returns 409. A final receipt has a
status (`done`, `failed`, `needs_you`, `cancelled`) and a nonempty summary of at
most 4000 UTF-16 code units. `needs_you` requires an `ask` with `key`, `question`,
and optional `options` and `recommend`. `resolve` clears earlier ask keys.

`ahead` is allowed only on queued receipts, as an integer from 1 through 99.
Failed finals may use the advertised reasons `refused`, `token_limit` and
`no_result`. These are failure reports that the user opens, not questions.
Unknown top-level receipt fields and invalid field values return 400.

### `ask.kind`

A runner sends the optional nested `ask.kind` only after the heartbeat's
`accepts` contains `ask.kind`. Its only values are `permission` (waiting for
approval) and `question` (waiting for an answer). An absent kind keeps the
original generic waiting behavior. Invalid values, including `problem`, null,
an empty string, numbers and objects, return 400 `INVALID_RECEIPT` before any
ask or receipt is stored. Kind participates in the receipt replay fingerprint.

```json
{
  "type": "final",
  "status": "needs_you",
  "ask": { "key": "decision", "question": "Continue?", "kind": "permission" }
}
```

The example omits the normal receipt id, work id, token and summary for brevity.
The resident retains kind on unresolved asks and returns it as `asks[].kind`
on the thread page. Waiting items keep `kind: "ask"` and carry this subtype in
`askKind`; the page labels these as "等你批准" (waiting for approval) or "等你回答"
(waiting for an answer). Older rows and senders without kind retain their original labels.
A receipt permission ask is not a live `/permission` handle: it never acquires
an Allow/Deny handle or grants a tool permission by itself. Existing reply,
resolve and ask expiration behavior is unchanged.

A helper that has stopped because of refusal, a token limit or no result sends
a failed final with the appropriate advertised reason, not a `problem` ask.

### `job.grant`

A runner holds a permission request for the owner only for a short while. When
nobody answers in time, the turn ends `needs_you` with a `permission` ask, and
the machine moves on to other work. With `job.grant` in `accepts`, that ask may
carry a one-time grant id, `ask.grant`: `g_` and 10 lowercase hex digits. The
runner keeps what the grant covers (the requests that ran out of time on that
thread); the resident never sees or judges the action itself.

```json
{
  "type": "final",
  "status": "needs_you",
  "ask": { "key": "perm:…", "kind": "permission", "grant": "g_0123456789", "question": "The helper wanted to …" }
}
```

A grant on an ask without `kind: "permission"`, or one that is not well formed,
returns 400 `INVALID_RECEIPT` before anything is stored. The grant is part of
the receipt's replay fingerprint. The resident keeps it with the open ask and
never shows it to the page, the waiting list or the model.

When the owner taps 允许 on that card, the resident sends a `say` to the same
thread whose text tells the helper the action was allowed and to run it again
unchanged, with the grant as a top-level `grant` field on the work:

```json
{ "workId": "w_…", "token": "wt_…", "thread": "t_…", "kind": "say", "interrupt": true, "text": "允许。…", "grant": "g_0123456789" }
```

Only her 允许 on the card adds it: 拒绝, her own words in the thread, the
resident's follow-ups and `cancel` never carry one. The runner redeems a grant
at most once, for a request that matches what it covered; anything else is held
as usual. An older runner ignores the field and holds the request again, as
before. Answering a request while it is still held (the live Allow / Deny
item, `/permission`) is unchanged.

Verification: `npm run typecheck`, `node test/machine-ask-kind.mjs`, `node test/machine-grant.mjs`,
`node test/machine.mjs`, `node test/waiting.mjs`, `node test/machine-perms.mjs`,
and `node test/web-ui.mjs`.
