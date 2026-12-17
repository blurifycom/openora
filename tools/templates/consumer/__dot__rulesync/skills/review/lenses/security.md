# Security

- [ ] For every guard added or touched: how a hostile caller bypasses it (spoofed header, absent value that skips the check, ordering that drains another's budget).
- [ ] Admin handlers await `adminGuard.assert(context, <resource>, <action>)` first; player routes take the player from the session, never from the body; no path to another player's resource.
- [ ] No secret, PII or connection string in source, templates, logs, event payloads, error messages or the OpenAPI surface.
- [ ] Reset, verification and 2FA tokens are single-use, expiring, never logged and leak no account existence; 2FA cannot be skipped; attempts are limited.
- [ ] External input is Zod-validated; no interpolated SQL; vendor calls only through adapters; webhooks verified.
- [ ] No rebind path around a sealed compliance token, and no client-only authz: the server enforces what the UI hides.
- [ ] Nothing secret reaches `NEXT_PUBLIC_*` or the browser bundle; staff-supplied URLs shown to players have an allowed scheme and host.
- [ ] A seed or fixture that deletes or overwrites rows refuses to run outside local and test environments.
- [ ] Sessions are created, read and revoked only through the better-auth integration.
