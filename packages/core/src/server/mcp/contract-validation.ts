import {
  MCP_ACTION_TYPE_ID_PATTERN,
  MCP_TOOL_ID_PATTERN,
  type ActionTypeContract,
  type McpToolContract,
} from '@openora/core/contracts';
import {
  type McpRegistrations,
  idRejection,
  duplicateIdRejection,
  modelNameRejection,
  describedRejection,
  toolClassRejection,
  iamRejection,
  errorCodesRejection,
  factoryRejection,
  reversibleRejection,
  benefitsPlayerRejection,
} from './identity-checks.js';
import { inputSchemaRejection, outputSchemaRejection } from './schema-checks.js';
import { benefitsPlayerWhenRejection, distinctByRejection } from './action-type-checks.js';

export { idRejection, isText, mcpToolModelName, reversibleRejection } from './identity-checks.js';

type McpRegistrationCandidate<Contract> = {
  contract: Contract;
  owner: string;
  factory: unknown;
};

export function assertValidMcpTool(
  { contract, owner, factory }: McpRegistrationCandidate<McpToolContract>,
  registered: McpRegistrations,
): void {
  const rejection =
    idRejection(
      contract.id,
      MCP_TOOL_ID_PATTERN,
      'lowercase dotted segments like "player.summary"',
    ) ??
    duplicateIdRejection(contract.id, registered) ??
    modelNameRejection(contract.id, registered.tools) ??
    describedRejection(contract) ??
    toolClassRejection(contract.class) ??
    iamRejection(contract.iam, {
      problem: 'iam is missing',
      fix: 'name the adminStatement resource and action the caller must hold, eg { resource: "player", action: "view" }',
    }) ??
    errorCodesRejection(contract.errors) ??
    factoryRejection(factory, '(c) => async (input, run) => output') ??
    inputSchemaRejection(contract.inputSchema, 'inputSchema') ??
    outputSchemaRejection(contract);
  if (rejection) {
    throw new Error(
      `[mcp] tool "${String(contract.id)}" (plugin "${owner}"): ${rejection.problem} - ${rejection.fix}`,
    );
  }
}

export function assertValidActionType(
  { contract, owner, factory }: McpRegistrationCandidate<ActionTypeContract>,
  registered: McpRegistrations,
): void {
  const rejection =
    idRejection(
      contract.id,
      MCP_ACTION_TYPE_ID_PATTERN,
      'a snake_case verb phrase like "hold_withdrawal"',
    ) ??
    duplicateIdRejection(contract.id, registered) ??
    describedRejection(contract) ??
    reversibleRejection(contract.reversible) ??
    benefitsPlayerRejection(contract.benefitsPlayer) ??
    iamRejection(contract.iam, {
      problem: 'every action type must name the IAM resource its executor needs',
      fix: 'add iam: { resource, action } from adminStatement, eg { resource: "withdrawal", action: "hold" }',
    }) ??
    errorCodesRejection(contract.errors) ??
    factoryRejection(factory, '(c) => ({ precondition, execute })') ??
    inputSchemaRejection(contract.payloadSchema, 'payloadSchema') ??
    benefitsPlayerWhenRejection(contract) ??
    distinctByRejection(contract);
  if (rejection) {
    throw new Error(
      `[mcp] action type "${String(contract.id)}" (plugin "${owner}"): ${rejection.problem} - ${rejection.fix}`,
    );
  }
}
