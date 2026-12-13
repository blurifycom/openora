{
  "base": "{{mrTarget}}",
  "billing": "subscription",
  "escalateAfter": 2,
  "roles": {
    "planner": {
      "claude": { "model": "claude-opus-5-5" },
      "codex": { "model": "gpt-6.2-sol", "effort": "high" }
    },
    "implementer": {
      "claude": { "model": "claude-haiku-5-5" },
      "codex": { "model": "gpt-6-luna" }
    },
    "escalation": {
      "claude": { "model": "claude-sonnet-5-5" },
      "codex": { "model": "gpt-6.1-terra" }
    },
    "qa": {
      "claude": { "model": "claude-haiku-5-5" },
      "codex": { "model": "gpt-6-luna" }
    },
    "verifier": {
      "subscription": {
        "claude": { "model": "claude-opus-5-5" },
        "codex": { "model": "gpt-6.1-terra" }
      },
      "api": {
        "claude": { "model": "claude-haiku-5-5" },
        "codex": { "model": "gpt-6-luna" }
      },
      "money": {
        "claude": { "model": "claude-opus-5-5" },
        "codex": { "model": "gpt-6.1-terra" }
      }
    }
  },
  "moneyPaths": [
    "(^|/|-)(wallet|payments?|custody|ledger|bonus|limits?|kyc|aml|audit|self-exclusion|responsible-gambling)(/|-|\\.|$)"
  ],
  "locked": [
    "^\\.github/",
    "^\\.gitlab-ci\\.ya?ml$",
    "^\\.husky/",
    "^\\.claude/settings\\.json$",
    "^\\.rulesync/(hooks/|hooks\\.json$|roles\\.json$)",
    "^tools/sdlc/",
    "^\\.dependency-cruiser[^/]*\\.cjs$",
    "^\\.oxlintrc[^/]*$"
  ]
}
