# Contract and boundaries

- [ ] No import of another module's internals; engine zones import no domain; `react` never imports `server`; new plugins registered only in `extensions.config.ts`; no frontend code.
- [ ] Zod schemas live in the owning contract, with typed `.input()` and `.output()`; no ad-hoc handler schema, no re-declared wire shape, no `z.any()` or `z.unknown()` in a public contract.
- [ ] A breaking change to a route, event payload, export, adapter port or config field has a migration path and the PR says so.
- [ ] A new public type or option is exported from the barrel its siblings use; a new domain error carries a typed reason in `data`.
- [ ] Tables only in the owning module's schema, no cross-module foreign key, a generated migration per table change, `timestamptz` and snake_case.
- [ ] Every state-changing action leaves an audit entry, on failure and refund branches too, with the action declared in the typed action list.
- [ ] Core encodes no single operator's jurisdiction rule, vendor, limit or flow without a seam others can bind.
- [ ] TypeScript: no `any`, no `interface`, no non-null `!`, no bare cast, no default export (a plugin entry excepted), no deep `dist` import.
