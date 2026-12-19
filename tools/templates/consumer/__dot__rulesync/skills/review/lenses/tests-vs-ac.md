# Tests against acceptance criteria

- [ ] Every acceptance criterion has a status: met, not met, or not verifiable, with where it was observed.
- [ ] A new or changed route has an E2E through `bootTestApp` with a happy and a hostile path; guarded routes have authz negatives.
- [ ] Every added test fails without the change; an assertion that accepts any rejection proves nothing.
- [ ] No mocked database, repository or sibling service.
- [ ] An inner-tier test whose outcome an outer test already asserts, with nothing extra, is flagged for removal; pure-function branch tests are exempt.
- [ ] Claim audit: every row of the tester's verdict table is checked against the diff - its Test asserts the After it claims, and Before matches what the base code does. A row whose Test asserts less than the row says is a finding.
- [ ] Every changed hunk is reached by some row; a hunk no row reaches is listed as "read this code" for the human reviewer.
- [ ] Where a regression map exists, it covers the diff: a changed caller-facing function, query, route or table with no map row is a finding.
