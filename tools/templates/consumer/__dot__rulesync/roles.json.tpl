{
  "base": "{{mrTarget}}",
  "billing": "subscription",
  "escalateAfter": 2,
  "limits": {
    "rounds": 3,
    "reviewRounds": 2
  },
  "provider": "anthropic",
  "allowedProviders": [
    "anthropic"
  ],
  "providers": {
    "anthropic": {
      "runtime": "claude",
      "models": {
        "deep": "claude-opus-5-5",
        "mid": "claude-sonnet-5-5",
        "cheap": "claude-haiku-5-5"
      }
    },
    "openai": {
      "runtime": "codex",
      "models": {
        "deep": "gpt-6.2-sol",
        "mid": "gpt-6.1-terra",
        "cheap": "gpt-6-luna"
      }
    },
    "bedrock-eu": {
      "runtime": "claude",
      "env": {
        "CLAUDE_CODE_USE_BEDROCK": "1",
        "AWS_REGION": "eu-central-1"
      },
      "models": {
        "deep": "eu.anthropic.claude-opus-5-5-v1:0",
        "mid": "eu.anthropic.claude-sonnet-5-5-v1:0",
        "cheap": "eu.anthropic.claude-haiku-5-5-v1:0"
      }
    },
    "azure-eu": {
      "runtime": "codex",
      "codexProvider": "azure",
      "models": {
        "deep": "sol-eu-deployment",
        "mid": "terra-eu-deployment",
        "cheap": "luna-eu-deployment"
      }
    },
    "openrouter": {
      "runtime": "opencode",
      "models": {
        "deep": "openrouter/anthropic/claude-opus-5-5",
        "mid": "openrouter/anthropic/claude-sonnet-5-5",
        "cheap": "openrouter/openai/gpt-6-luna"
      }
    },
    "router": {
      "runtime": "opencode",
      "models": {
        "deep": "router/planner",
        "mid": "router/verifier",
        "cheap": "router/implementer"
      }
    }
  },
  "prices": {
    "anthropic/claude-opus-5-5": {
      "input": 4,
      "cacheWrite": 5,
      "cachedInput": 0.2,
      "output": 20
    },
    "anthropic/claude-sonnet-5-5": {
      "input": 2,
      "cacheWrite": 2.5,
      "cachedInput": 0.1,
      "output": 10
    },
    "anthropic/claude-haiku-5-5": {
      "input": 0.1,
      "cacheWrite": 0.125,
      "cachedInput": 0.01,
      "output": 0.5
    },
    "openai/gpt-6.2-sol": {
      "input": 2,
      "cacheWrite": 2.5,
      "cachedInput": 0.1,
      "output": 10
    },
    "openai/gpt-6.1-terra": {
      "input": 1,
      "cacheWrite": 1.25,
      "cachedInput": 0.05,
      "output": 5
    },
    "openai/gpt-6-luna": {
      "input": 0.1,
      "cacheWrite": 0.125,
      "cachedInput": 0.01,
      "output": 0.5
    }
  },
  "roles": {
    "lead": {
      "tier": "deep",
      "effort": "medium"
    },
    "planner": {
      "tier": "deep",
      "effort": "high"
    },
    "implementer": {
      "tier": "cheap",
      "money": "mid",
      "effort": "medium"
    },
    "escalation": {
      "tier": "mid",
      "money": "mid",
      "effort": "high"
    },
    "qa": {
      "tier": "cheap",
      "effort": "medium"
    },
    "verifier": {
      "tier": "deep",
      "api": "mid",
      "money": "deep",
      "effort": "high"
    },
    "documenter": {
      "tier": "cheap",
      "effort": "low"
    },
    "reporter": {
      "tier": "cheap",
      "effort": "low"
    }
  },
  "verifier": {
    "otherProvider": null
  },
  "moneyPaths": [
    "(^|[-_./])(wallets?|payments?|custody|ledger|bonus(es)?|limits?|kyc|aml|audit|self-exclusion|exclusions?|responsible-gambling|rng|on-ramp|swaps?|turnover|eligibility|aggregator|exchange-rate|sportsbook|promo|compliance|gaming-commands|rg|geo|money|outbox|sealed|deposits?|withdraw(s|al|als)?|wager(s|ing)?|payouts?|cashouts?|settle(d|ment|ments)?|balances?)([-_./]|$)"
  ],
  "locked": [
    "^\\.github/",
    "^\\.gitlab-ci\\.ya?ml$",
    "^\\.husky/",
    "^\\.gitleaks(\\.toml|ignore)$",
    "^\\.claude/settings\\.json$",
    "^\\.rulesync/(hooks/|hooks\\.json$|roles\\.json$)",
    "^tools/sdlc/",
    "^\\.dependency-cruiser[^/]*\\.cjs$",
    "^\\.oxlintrc[^/]*$",
    "^\\.rulesync/skills/review/",
    "^docs/standards/skills/"
  ]
}
