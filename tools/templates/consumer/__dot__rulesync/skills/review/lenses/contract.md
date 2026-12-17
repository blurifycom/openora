# Contract and boundaries

- [ ] No edit to `@openora/*` or `node_modules`; extension only through `extensions.config.ts`, overlay plugins and adapters.
- [ ] No deep import into core internals or another module's internals; overlays reach platform data through the typed client, events or a read-only `/schema`.
- [ ] Zod schemas live with their owner and types are inferred; no `z.any()` or `z.unknown()` on a public edge.
- [ ] A breaking change to a route, event payload, export, adapter port or config field has a migration path and the MR says so.
- [ ] A generated migration per table change; no `DROP`, `RENAME` or type change in the same release as the reader change.
- [ ] Every state-changing action leaves an audit entry, on failure and refund branches too.
- [ ] TypeScript: no `any`, no `interface`, no non-null `!`, no bare cast, no default export (a plugin entry excepted), no deep `dist` import.
