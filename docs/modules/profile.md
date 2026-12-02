# Profile

The module behind a player's own profile: the personal fields, the privacy toggles, the display
currency and the username change. `docs/catalog.json` is the exhaustive list of its routes, tables
and events; this file does not repeat it.

## Refusing a profile update from outside core

An operator that keeps player state outside core can bind the `PROFILE_UPDATE_POLICY` port
(`packages/core/src/contracts/adapters/profile-update-policy.ts`) to veto a player's own profile
update. `ProfileService.updateMyProfile` calls it inside the update transaction, after the player
row is locked and the changed fields are worked out, and before anything is written. The policy
receives the same transaction, the player's user id and only the fields that actually change, so a
rule can read or write the operator's own tables atomically with the profile write.

A refusal rolls the whole update back: no profile row changes, no username change is applied and no
audit record is written. The player sees a conflict whose typed data carries the policy's reason,
so a client keys its copy off that reason rather than the message. The reason is sent to the player
as is, so it must be a stable code that carries no personal data or internal state; a decision that
does not match `ProfileUpdateDecisionSchema` fails the request and writes nothing. The policy gets a
frozen copy of the changed fields: it can only allow or refuse the update, never change what is
written.

The policy is not asked about a request that changes nothing, and not about a username-only change,
because the username lives in identity and is not part of the profile fields the policy sees. A
request that changes a profile field and the username is checked once, on the profile fields. With
no policy bound, every valid update is written, and the boot log says so.
