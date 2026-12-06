# Initial prompt (2026-12-06)

Source: one T3 Code thread of the owner. The orchestrator agent built Pi capture in the owner's private copy of this app first (merged there), then ported it here. Private parts are replaced with `[removed: private]`.

## The owner's requests, word for word

1. > i just trired a pi / antigravity chat and it isnt showing up in [removed: private]

2. > also - does openrouters model api include images of the model brand? like it'd be cool if we could use the model brand that actually ran instead of a generic pi one

3. > also i assume we have some sort of methodology that handles if the ingester is down so tht it doesnt loose data and can just send whatever isnt received yet once its bck online

4. > also what is this even mean? [an image of the group note "Σ Totals of 11 sessions" in the Sessions list]

5. > i dont know what Σ means - us e plain english

6. > how do i run migrate from te script? this should all be possible in-app and dont gorget intellagents needs it to
   >
   > like if someone adds a new agent we need it to make sure it is caught up with anything it may have missed (read transcript history and include anything it hasnt processed yet idempotently) and all that

## Scope of this spec

- Requests 1, 2, 4, 5: Pi capture, the vendor mark of the model that answered, and the plain group note.
- Request 6, second paragraph: one full-history pass for each harness that a collector update adds.
- Request 3 needed an answer only: the collector already keeps a read offset per file and moves it only after a 2xx answer.
- Request 6, first paragraph (in-app updates and migrations) is a separate spec. The owner chose its design on 2026-12-06: a host updater service, an owner-only schema user for the app, and this repository first.
