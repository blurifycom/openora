---
root: false
targets:
  - '*'
globs:
  - 'apps/**'
  - 'packages/**'
  - 'package.json'
  - 'pnpm-workspace.yaml'
description: OSS core is read-only except in an OSS worktree (paired changes); enforced import/module boundaries.
---

# OSS core + import boundaries

## Never patch OSS core in place

`@openora/*` is a dependency - read it for reference, never patch it where it is installed.

- Do NOT edit `node_modules/**` or the main linked OSS checkout (`{{ossDir}}`). The `guard-core` hook denies those writes in every agent tool; don't route around it with `sed`, redirection, or scripts. A patched dependency is lost on reinstall and diverges from the published package, and other sessions build against the main checkout.
- Extend from the OUTSIDE first: overlay plugins, adapter rebindings, UI plugins, config.

## Changing OSS core (paired change)

When a fix can only live in core, change it in core - in a git worktree of `{{ossDir}}`, the one OSS path the hook lets you write. Works the same from any agent tool; `docs/agents/cross-repo.md` lists how each tool is granted access to `{{ossDir}}`.

**Two paths, by size.** This repo's hooks run only in this repo's sessions: from here, the OSS repo's own hooks, `oss-dev` MCP server, reviewer agents and skills never load, whatever directories the session is granted. So pick the path by what the change needs:

- **Small fix in place**: an export, a field, a few lines that need none of the OSS repo's reviewers. Make it in the worktree yourself, steps 1-6 below, with the manual `pnpm -C <worktree> verify`.
- **Real core work through `pnpm oss:session <branch> "<brief>"`**: a new module or feature, a contract or schema change, anything that needs the OSS repo's reviewers. It runs `pnpm oss:worktree <branch>`, then a full session rooted in the worktree (its hooks, `oss-dev`, its agents) with a fixed preamble: a paired change, follow the OSS rules, no operator name or ticket id in any file, end on an OSS PR (opened as a draft, marked ready by the OSS `babysit` once green). Headless by default: it prints the session's final reply (PR url, branch, what changed, what this repo must do) and `session: <id>`, and exits non-zero on a failed run. Rerun it with a follow-up brief to resume the same session, `--fresh` to start over. `--iterm2` opens the session in a new iTerm2 pane split from the caller's (a zsh or bash profile), only when the user is at the machine and asks to watch it. The OSS session delivers with its own `deliver` skill, and running `oss:session` is the confirmation for its push and draft PR on that branch. The brief carries the genericity answer below and the generic behavior wanted, never this operator's name or ticket text.

The `handoff` skill stays for work a person picks up in their own session in the OSS repo.

**Genericity test - before the first edit.** Core serves every operator, and this session carries this operator's requirements. Write down, for the OSS PR's Why section: why it cannot be an overlay, adapter, or config here, and why another operator would want the same change. If only this operator needs it, core gets only the seam (an adapter token, an event, a config field, a hook) and the behavior stays in this repo. Jurisdiction rules, vendor specifics, and limits or flows only this operator uses never go into core.

1. `pnpm oss:worktree <branch>`, with this repo's branch name: the same name in both repos is how skills pair the two requests. It creates or reuses `{{ossDir}}/.worktrees/<branch, / as +>` and installs its dependencies. `--link` also builds it and points `pnpm link:oss` at it, so this repo runs against the change; rebuild with `pnpm -C <worktree> build` after each core edit.
2. Before the first edit there, read `<worktree>/AGENTS.md`, every `<worktree>/.rulesync/rules/*.md`, and the `<worktree>/docs/standards/` file for the kind of change. Files in the worktree follow the OSS rules; files in this repo follow this repo's rules. On conflict, the file's location decides.
3. Review before any push. The OSS repo's own edit hooks (format, lint, typecheck) and its review skill do not run from this session, so do their work yourself: run `pnpm -C <worktree> verify`, then review the worktree diff by `<worktree>/docs/standards/skills/review.md`, applying the lens checklists in `<worktree>/.rulesync/skills/review/lenses/`: `correctness.md` and `contract.md` always, `security.md` for auth paths, `money-rg.md` for money, KYC, or RG paths. Fix every BLOCK, and re-check the genericity test against the final diff.
4. Commit and open the OSS pull request from the worktree, per `<worktree>/docs/standards/skills/delivery.md`, with its own explicit push confirmation. The OSS repo is public: its commits and PR carry the bare ticket key at most - no operator name, no internal URL, no link to this repo's request, and no ticket text or operator-specific domain detail. Describe the change in generic terms.
5. The shared branch name pairs the two requests. The OSS PR never links back to this repo or names the operator. This repo's request carries the OSS PR url in its description (the `deliver` skill adds it) and nothing else about the OSS repo.
6. Never `git checkout` a branch in the main `{{ossDir}}` checkout. Remove the worktree with `pnpm oss:worktree <branch> --remove` once both requests have merged; that also drops the stored `oss:session` id, which lives in the worktree's git dir.


## Import boundaries (enforced)

Enforced by `pnpm check:lint` (oxlint, per-edit), the pre-commit hook, CI, and the agent PostToolUse hook - plus `pnpm check:boundaries` (dependency-cruiser, one graph per app/package via turbo) and `pnpm check:shape` in repos that ship them. Fix the import, never work around a violation.

### Across packages

- No deep OSS imports: `@openora/*/src/*` or `/dist/*` - import only the package entrypoint (oxlint owns this one; every published entrypoint resolves into `dist/`, so the boundary graph cannot tell the two apart).
- No deep `{{scope}}/ui` imports - only the barrel.
- No app-to-app imports (`apps/web` <-> `apps/backoffice` <-> `apps/api`) - extract shared code to `packages/*`. Never reach across with a relative `../../apps/` path either.
- No deep workspace-package imports - only the index entrypoint.
- No import cycles.
- A shared package (`packages/*`) must not import from an app.
- `{{scope}}/ui` is renderer- and router-agnostic: no `next`, no router package. Take the capability through an injected adapter (see `navigation.tsx`).
- No Node builtins in browser code (the Next instrumentation/proxy entries and `src/lib/api-server.*` are the declared exceptions).

### Inside an app (ADR-0001)

- No cross-module imports; a module is reached only through its barrel `index.ts`.
- Layering inside a module: `pages/` is the leaf - `components/`, `hooks/`, `utils/` must not import it; `utils/` must not import `components/`, `hooks/` or `pages/`.
- A file inside a module must not import its own barrel.
- The shared kernel (`src/lib`, `src/hooks`, `src/utils`, `src/components`) must not import a feature module - dependencies point inwards.
- Routes are leaves: nothing may import `src/app/**` (web) or `src/routes/**` / `routeTree.gen.ts` (backoffice, except `main.tsx`).
- Transport clients (`@orpc/client`, `@orpc/openapi-client`, `@orpc/tanstack-query`) are constructed in `src/lib/` only.
- A `'use client'` file must not import server-only code (`next/headers`, `src/lib/api-server.*`, `*.server.ts`).

### Dependency manifest hygiene

- Every import resolves; every npm package used is declared in that package's own `package.json`; no package sits in two dependency sections (a library's devDependency + peerDependency pair is the exception).
- Production code imports no devDependency and no test/mock/fixture file.

### Structure checks (`pnpm check:shape`, in repos that ship it)

Runs the checks a dependency graph cannot make, because they are about files that do not exist or edges that do not exist:

- Every module has `index.ts`. An `AGENTS.md` is optional - only for knowledge local to the module that the rules and the code do not show. A `check:shape` that still requires one drops that assertion with this rule, or the gate contradicts it.
- The barrel re-exports only; the single side effect it may carry is `import './locales'`.
- Every file under a module's `pages|components|hooks|utils` is reachable from the barrel, and every `packages/ui/src` file from the `{{scope}}/ui` barrel - otherwise it is dead code.

Each app/package owns its own `.dependency-cruiser.cjs` (its own tsconfig for `@/*` alias resolution) built on the shared rule/option helpers in `.dependency-cruiser.shared.cjs`. Where the repo ships `pnpm gen:boundaries-graph`, it renders each package's graph (needs Graphviz).

The shared options keep npm packages in the graph on purpose - a dependency-type rule can only judge a package that is a node - so build output is excluded per workspace path, never as a bare `/dist/`.
