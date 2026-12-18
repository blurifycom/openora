---
'@openora/core': patch
---

A manual KYC override to Approved now stores the `approved` status instead of `manually_overridden`, so the saved status matches the confirmation the staff member saw and the player appears under the Approved filter. The manual origin remains in the verification history and the audit entry. A player whose latest basic verification is a manual approval is still skipped by the cumulative-deposit re-KYC check, as before. Players already stored as `manually_overridden` keep that status until staff override them again. Overriding a basic tier status the player already has, when no verification row exists yet, now records the manual decision instead of returning not found. Overriding a player whose latest basic verification already has the chosen status stays a no-op, so staff cannot use it to make a vendor-approved player exempt from the deposit re-KYC check.
