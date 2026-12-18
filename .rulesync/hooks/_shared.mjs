import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

export function readPayload() {
  try {
    return JSON.parse(readFileSync(0, 'utf8') || '{}');
  } catch {
    return {};
  }
}

const PATCH_PATH = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm;
const TOOL_KINDS = {
  shell: ['Bash', 'exec_command'],
  edit: ['apply_patch', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit'],
  spawn: ['Agent', 'Task', 'spawn_agent', 'task'],
};

export const toolKind = (payload) =>
  Object.keys(TOOL_KINDS).find((kind) => TOOL_KINDS[kind].includes(payload.tool_name));

const rawCommand = (payload) =>
  String(payload.tool_input?.command ?? payload.tool_input?.cmd ?? '');
const isPatch = (payload) => payload.tool_name === 'apply_patch';

export function extractCommand(payload) {
  return isPatch(payload) ? '' : rawCommand(payload);
}

export function extractFilePaths(payload) {
  if (isPatch(payload)) {
    const patch = String(payload.tool_input?.input ?? rawCommand(payload));
    return [...patch.matchAll(PATCH_PATH)].map((match) => match[1].trim());
  }
  const ti = payload.tool_input ?? {};
  const filePath = ti.file_path ?? ti.path;
  return filePath ? [String(filePath)] : [];
}

export const extractBrief = (payload) =>
  String(payload.tool_input?.prompt ?? payload.tool_input?.message ?? '');

export const extractAgentType = (payload) =>
  String(payload.tool_input?.subagent_type ?? payload.tool_input?.agent_type ?? '').toLowerCase();

export const projectRoot = () => {
  if (process.env.CLAUDE_PROJECT_DIR) {
    return process.env.CLAUDE_PROJECT_DIR;
  }
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  } catch {
    return process.cwd();
  }
};

export function deny(message) {
  process.stderr.write(message.endsWith('\n') ? message : message + '\n');
  process.exit(2);
}
