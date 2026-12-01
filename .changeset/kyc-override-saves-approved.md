---
'@openora/core': patch
---

A manual KYC override to Approved now stores the `approved` status instead of `manually_overridden`, so the saved status matches the confirmation the staff member saw and the player stays in the Approved filter. The manual origin remains in the verification history and the audit entry.
