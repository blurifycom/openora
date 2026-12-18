// Shared helpers for the cross-CLI hook guards.
//
// One script serves Claude Code, Codex CLI, and Gemini CLI. Each passes the tool
// call as JSON on stdin:
//   Claude / Gemini : { tool_name, tool_input: { command?, file_path? } }
//   Codex           : same, except an edit is { tool_name: "apply_patch", tool_input: { command: "<patch>" } },
//                     the paths only in its "*** Add File: <path>" style headers; an Edit|Write
//                     matcher matches apply_patch
//
// Deny is universal: exit code 2 + a message on stderr. Every other path exits 0
// (allow). We FAIL OPEN on any parse error or uncertainty, so a crashing guard
// never blocks real work; we only block on a positive match.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** Read the hook payload from stdin; {} on any error. */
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

/** Deny the tool call (works on Claude, Codex, Gemini). */
export function deny(message) {
  process.stderr.write(message.endsWith('\n') ? message : message + '\n');
  process.exit(2);
}

const HEREDOC = /<<-?\s*(['"]?)([\w-]+)\1[^\n]*\n[\s\S]*?\n\s*\2[ \t]*(?=\n|$)/g;

/** Shell words: glued quotes join (`-i''` is `-i`), an empty string stays, separators are words. */
export const words = (command) =>
  [
    ...command
      .replace(HEREDOC, '')
      .matchAll(/(&&|\|\||[;|&\n])|((?:'[^']*'|"(?:[^"\\]|\\.)*"|[^\s'";|&])+)/g),
  ].map(([, separator, word]) =>
    separator
      ? separator === '\n'
        ? ';'
        : separator
      : [...word.matchAll(/'([^']*)'|"((?:[^"\\]|\\.)*)"|([^'"]+)/g)]
          .map(([, single, double, bare]) => single ?? double ?? bare)
          .join(''),
  );
