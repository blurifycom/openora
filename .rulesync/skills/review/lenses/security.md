# Security

- [ ] For every guard added or touched: how a hostile caller bypasses it (spoofed header, absent value that skips the check, ordering that drains another's budget).
- [ ] Admin handlers await `adminGuard.assert(context, <resource>, <action>)` first, or their route uses `requireAdmin`; player routes take the player from the session, never from the body; no path to another player's resource.
- [ ] No secret, PII or connection string in source, templates, logs, event payloads, error messages or the OpenAPI surface.
- [ ] Reset, verification and 2FA tokens are single-use, expiring, never logged and leak no account existence; 2FA cannot be skipped; attempts are limited.
- [ ] External input is Zod-validated; no interpolated SQL; vendor calls only through adapters; webhooks verified.
- [ ] No rebind path around a `SealedToken` service.
- [ ] Sessions are created, read and revoked only through the better-auth integration.
