import {
  MCP_COMMON_ERROR_CODES,
  MCP_ERROR_CODE_PATTERN,
  MCP_TOOL_CLASSES,
  adminStatement,
  type ActionTypeContract,
  type McpIamRequirement,
  type McpToolContract,
} from '@openora/core/contracts';
import type { Rejection } from './schema-checks.js';

const MAX_ID_LENGTH = 64;

const MAX_TITLE_LENGTH = 80;

const MAX_DESCRIPTION_LENGTH = 1024;

const STATEMENT_ACTIONS = new Map<string, readonly string[]>(Object.entries(adminStatement));

export type McpRegistrations = {
  tools: readonly { contract: McpToolContract; owner: string }[];
  actions: readonly { contract: ActionTypeContract; owner: string }[];
};

export function mcpToolModelName(toolId: string): string {
  return toolId.replaceAll('.', '_');
}

export function idRejection(id: unknown, pattern: RegExp, example: string): Rejection | null {
  if (typeof id === 'string' && id.length <= MAX_ID_LENGTH && pattern.test(id)) {
    return null;
  }
  return {
    problem: `id must match ${pattern} and be at most ${MAX_ID_LENGTH} characters`,
    fix: `use ${example}`,
  };
}

export function duplicateIdRejection(id: string, registered: McpRegistrations): Rejection | null {
  const tool = registered.tools.find((entry) => entry.contract.id === id);
  const action = registered.actions.find((entry) => entry.contract.id === id);
  const clash = tool
    ? `a tool of plugin "${tool.owner}"`
    : action
      ? `an action type of plugin "${action.owner}"`
      : null;
  if (!clash) {
    return null;
  }
  return {
    problem: `id is already registered as ${clash}`,
    fix: 'ids are unique across tools and action types; rename one of them',
  };
}

export function modelNameRejection(id: string, tools: McpRegistrations['tools']): Rejection | null {
  const modelName = mcpToolModelName(id);
  const clash = tools.find((entry) => mcpToolModelName(entry.contract.id) === modelName);
  if (!clash) {
    return null;
  }
  return {
    problem: `model name "${modelName}" collides with tool "${clash.contract.id}" of plugin "${clash.owner}"`,
    fix: 'models see "." as "_", so pick an id that stays unique after that replacement',
  };
}

export function isText(value: unknown, maxLength: number): boolean {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength;
}

export function describedRejection(contract: {
  title: unknown;
  description: unknown;
  schemaVersion: unknown;
}): Rejection | null {
  if (!isText(contract.title, MAX_TITLE_LENGTH)) {
    return {
      problem: `title must be 1..${MAX_TITLE_LENGTH} characters`,
      fix: 'give a short human-readable name',
    };
  }
  if (!isText(contract.description, MAX_DESCRIPTION_LENGTH)) {
    return {
      problem: `description must be 1..${MAX_DESCRIPTION_LENGTH} characters`,
      fix: 'say what it does and when a model should use it',
    };
  }
  if (!Number.isInteger(contract.schemaVersion) || Number(contract.schemaVersion) < 1) {
    return {
      problem: 'schemaVersion must be a positive integer',
      fix: 'start at 1 and bump it whenever a schema changes shape',
    };
  }
  return null;
}

export function toolClassRejection(toolClass: unknown): Rejection | null {
  if (MCP_TOOL_CLASSES.some((known) => known === toolClass)) {
    return null;
  }
  return {
    problem: `class must be one of ${MCP_TOOL_CLASSES.join(', ')}`,
    fix: 'use "read" for a lookup and "propose" for a tool that drafts a proposal',
  };
}

export function reversibleRejection(reversible: unknown): Rejection | null {
  if (typeof reversible === 'boolean') {
    return null;
  }
  return {
    problem: 'reversible must be a boolean',
    fix: 'state whether an approved action can be undone',
  };
}

export function benefitsPlayerRejection(benefitsPlayer: unknown): Rejection | null {
  if (benefitsPlayer === undefined || typeof benefitsPlayer === 'boolean') {
    return null;
  }
  return {
    problem: 'benefitsPlayer must be a boolean when present',
    fix: 'set true when an approved action grants the player a benefit, or leave it out',
  };
}

export function iamRejection(
  iam: McpIamRequirement | undefined,
  whenMissing: Rejection,
): Rejection | null {
  if (!iam) {
    return whenMissing;
  }
  const actions = STATEMENT_ACTIONS.get(iam.resource);
  if (!actions) {
    return {
      problem: `iam.resource "${String(iam.resource)}" is not in adminStatement`,
      fix: 'use a resource declared in contracts/schemas/iam.ts',
    };
  }
  if (!actions.includes(iam.action)) {
    return {
      problem: `iam.action "${String(iam.action)}" is not an action of "${iam.resource}"`,
      fix: `use one of: ${actions.join(', ')}`,
    };
  }
  return null;
}

export function errorCodesRejection(errors: readonly unknown[] | undefined): Rejection | null {
  if (!Array.isArray(errors)) {
    return {
      problem: 'errors must be an array of error codes',
      fix: 'declare errors: [] when nothing throws McpToolError',
    };
  }
  const seen = new Set<string>();
  for (const code of errors) {
    if (typeof code !== 'string' || !MCP_ERROR_CODE_PATTERN.test(code)) {
      return {
        problem: `error code "${String(code)}" must match ${MCP_ERROR_CODE_PATTERN}`,
        fix: 'use a lowercase snake_case code',
      };
    }
    if (MCP_COMMON_ERROR_CODES.some((common) => common === code)) {
      return {
        problem: `error code "${code}" is reserved by the kernel`,
        fix: 'declare a domain-specific code instead',
      };
    }
    if (seen.has(code)) {
      return { problem: `error code "${code}" is declared twice`, fix: 'list each code once' };
    }
    seen.add(code);
  }
  return null;
}

export function factoryRejection(factory: unknown, shape: string): Rejection | null {
  if (typeof factory === 'function') {
    return null;
  }
  return { problem: 'factory must be a function', fix: `pass ${shape} as the second argument` };
}
