# Mail

Outbound email leaves the platform one way: a caller hands `MAIL_DISPATCH` a
`{ key, data }` template, the `mail` module enqueues it onto the `mail-send` queue, and
the worker resolves the address and locale, renders once, and sends. See ADR-0038.

## Interfaces

Source of truth: the mail contract and adapter ports under `packages/core/src/contracts/`.

`EMAIL_SENDER.send({ to, subject, html, text })` - HTML and text are separate fields; the
transport never sniffs one string. `EMAIL_TEMPLATE_RENDERER.render(template, locale, name, code)`
receives the player's optional anti-phishing code and returns `{ subject, html, text }`. When the
code is non-null, a renderer must place it in its localized in-document layout.

## Default bindings

The `mail` module binds both at boot (`packages/core/src/mail/plugin.ts`):

- `EMAIL_SENDER` -> `StdoutEmailSender` (logs metadata, never sends).
- `EMAIL_TEMPLATE_RENDERER` -> `DefaultEmailTemplateRenderer` (English-only plain text
  for every key, with a minimal generated HTML body).

So the platform runs with no operator overlay - it just does not send real mail. With
`NODE_ENV=production` it refuses to boot until a real `EMAIL_SENDER` is bound.

## Operator overlay

An operator overlay rebinds one or both tokens **after** the `mail` plugin. A renderer
overlay adds languages and a designed HTML body; a sender overlay points at a real
provider (SMTP, SES, Postmark).

The overlay is a plugin with id `operator-mail` that depends on `mail` and, in `register`, provides
`EMAIL_SENDER` with a provider-backed sender (for example an SMTP sender fed by an `SMTP_URL` env
var) and `EMAIL_TEMPLATE_RENDERER` with a renderer of its own. Both tokens are declared in
`packages/core/src/contracts/adapters/mail.ts`; the defaults the overlay replaces live under
`packages/core/src/mail/adapters/`.

Register it in `extensions.config.ts` after the core `mail` entry (`Container` is
last-wins).

## Template keys

Auth and account: `verifyEmail`, `twoFactorOtp`, `resetPasswordOtp`, `adminResetPasswordOtp`,
`existingAccountSignUp`, `adminInvitation`, `welcome`, `emailChangeConfirmation`, `emailChanged`,
`twoFactorReset`.

Responsible gambling: `rgLimitUpdated`, `rgCoolingOffActivated`, `rgCoolingOffLifted`,
`rgSelfExclusionActivated`, `rgSelfExclusionLifted`. The two lifted mails tell the player they
can play again, so `MailService` skips them while `PLAY_ELIGIBILITY` still refuses play (another
exclusion, a suspension, a closure or a ban) and never sends them without that port.

Wallet: `depositCompleted`, `withdrawalApproved`, `withdrawalRejected`, `withdrawalCompleted`,
`withdrawalFailed`.

Compliance and security: `kycResubmissionRequested`, `securityLoginAlert`,
`securityWithdrawalRequested`, `securityAntiPhishingCodeChanged`.

`MAIL_TEMPLATE_KEYS` in `packages/core/src/contracts/schemas/mail.ts` is the canonical list.

`kycResubmissionRequested` data carries `tier` (`'basic'` or `'advanced'`, defaulting to
`'basic'`) next to `reason`, so a renderer can word a document resubmission differently from
a request for enhanced verification. The template is sent for both tiers, so an overlay renderer
of its own for this key must read `tier`; one that ignores it words an advanced request as a
document resubmission. The advanced tier's `reason` is internal and never reaches the player:
the notification worker nulls it, and the default renderer does not print it. A basic-tier
reason is shown.

An overlay renderer receives every built-in template key and owns the rendered result for each key;
there is no automatic fallback to the platform's English renderer.

`welcome` goes out when the player verifies their address, before the login gates have refused
an RG-blocked account or a blocked country. Its `promotionsEligible` is `true` only when the
account is not RG-restricted and the verifying IP passes the country check; a renderer that
advertises a bonus shows it only on `true` and sends the plain welcome otherwise.

## Delivery guarantee

`MAIL_DISPATCH` enqueues (with a short enqueue-retry); the `mail-send` worker retries the
send five times with a growing gap and a bounded concurrency. The durable queue envelope is
authenticated-encrypted with a key HKDF-derived from `AUTH_SECRET` (domain-separated from
every other use of the secret), so addresses, OTPs, and invitation tokens are not readable
from the queue backend. Rotating `AUTH_SECRET` makes any already-queued mail job
undecryptable - drain `mail-send` first (see ADR-0038 "Deployment"). For a
responsible-gambling or `kycResubmissionRequested`
template the worker writes an `AUDIT_WRITER` entry on both outcomes -
`mail.regulatory_delivery.sent` and `mail.regulatory_delivery.failed`, each carrying the
template key, recipient locale and attempt - because the regulator asks about the
notification at those events. The worker never sees a `kycResubmissionRequested` notice
whose notify job exhausts its five retries before reaching `MAIL_DISPATCH`; the notifications
module records that one itself as `mail.regulatory_delivery.failed` with reason
`enqueue_exhausted`, carrying the template key and attempt but no recipient locale.
