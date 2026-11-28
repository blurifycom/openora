{
  "name": "{{name}}",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "turbo run dev",
    "build": "turbo run build",
    "check:types": "turbo run check:types",
    "check:lint": "oxlint . && node node_modules/@openora/core/oxlint/check-file-wide-disable.mjs",
    "test:unit": "turbo run test:unit",
    "verify": "sh -c 'turbo run check:types check:lint test:unit \"$@\" && { [ $# -gt 0 ] || node .rulesync/hooks/guard-mr.mjs --stamp; }' verify",
    "gen:agents": "rulesync generate",
    "sync:agents": "node tools/sync-agents.mjs",
    "oss:session": "node tools/oss-session.mjs",
    "oss:worktree": "node tools/oss-worktree.mjs",
    "review:precheck": "node tools/review-precheck.mjs",
    "prepare": "node tools/sync-agents.mjs && rulesync generate",
    "db:migrate": "pnpm -F @{{name}}/api exec openora-migrate",
    "db:seed": "pnpm -F @{{name}}/api db:seed",
    "bootstrap": "node tools/bootstrap.mjs",
    "gen": "turbo gen"
  },
  "devDependencies": {
    "@openora/core": "{{coreVersion}}",
    "@openora/create": "{{coreVersion}}",
    "@openora/mcp": "latest",
    "@turbo/gen": "{{turboVersion}}",
    "@types/node": "{{typesNodeVersion}}",
    "oxlint": "{{oxlintVersion}}",
    "rulesync": "{{rulesyncVersion}}",
    "tsx": "{{tsxVersion}}",
    "turbo": "{{turboVersion}}",
    "typescript": "{{typescriptVersion}}"
  },
  "engines": {
    "node": ">=22.0.0",
    "pnpm": ">=12.21.0"
  },
  "packageManager": "{{packageManager}}"
}
