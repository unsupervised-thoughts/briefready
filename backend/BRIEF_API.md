# Brief API

All brief endpoints require the anonymous access token returned by
`POST /api/v1/analyze`:

```http
Authorization: Bearer <accessToken>
```

The raw token is never stored. The backend compares its SHA-256 hash with the
hash stored on the brief.

## Get a brief

`GET /api/v1/briefs/:id` returns the current brief without its token hash or
database timestamps.

## Edit a brief

`PATCH /api/v1/briefs/:id` accepts the current `version` and only the fields
that changed. Version is the version the client last read; on success the
server increments it and returns the complete updated brief.

```json
{
  "version": 1,
  "itemUpdates": [{ "id": "item_1", "value": "Marketing website" }]
}
```

`itemUpdates` can change item values, `questionUpdates` can change question
text, and `recommendationUpdates` can set a card's status to `accepted` or
`dismissed`. Unknown IDs return `NOT_FOUND`; stale versions return
`VERSION_CONFLICT`.

## Reconcile a client reply

`POST /api/v1/briefs/:id/reconcile` accepts `{ "replyText": "..." }`. The
backend analyzes the reply, verifies reply quotes, and updates existing
unresolved items when the reply directly answers them. Confirmed items are not
overwritten; contradictions become recommendation cards instead. Item offsets
for reply-sourced evidence refer to the saved reply identified by
`evidenceReplyId`. It then removes questions for resolved slots, recalculates
readiness, saves the reply and updates under `briefs/:id/replies/:replyId`,
appends recommendation cards, increments the brief version, and returns the
updated brief. Cards remain `pending` and do not change brief fields until
accepted.
