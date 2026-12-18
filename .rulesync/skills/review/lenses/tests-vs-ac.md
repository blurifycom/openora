# Tests against acceptance criteria

- [ ] Every acceptance criterion has a status: met, not met, or not verifiable, with where it was observed.
- [ ] A new or changed route has an E2E through `bootTestApp` with a happy and a hostile path; guarded routes have authz negatives.
- [ ] Every added test fails without the change; an assertion that accepts any rejection proves nothing.
- [ ] No mocked database, repository or sibling service.
- [ ] An inner-tier test whose outcome an outer test already asserts, with nothing extra, is flagged for removal; pure-function branch tests are exempt.
