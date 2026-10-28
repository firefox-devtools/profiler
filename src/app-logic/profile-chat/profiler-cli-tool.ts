/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The tool that the profile chat gives the model to run profiler-cli
 * commands. The transcript reads tool calls too, and is in the main bundle,
 * so this module must stay small.
 */

export const PROFILER_CLI_TOOL_NAME = 'run_profiler_cli';

export const PROFILER_CLI_TOOL_DESCRIPTION =
  'Run a profiler-cli command against the profile that is open in the page and return its text output. ' +
  'Pass the command line without the program name, e.g. "thread samples --limit 20" or "zoom push 2.7,3.1". ' +
  'Commands that select a thread, zoom or push filters change what the user sees.';

// The JSON schema of the tool input.
export const PROFILER_CLI_TOOL_PARAMETERS = {
  type: 'object' as const,
  properties: {
    args: {
      type: 'string',
      description:
        'The profiler-cli command line, e.g. "thread functions --search GC". Quote arguments with spaces.',
    },
  },
  required: ['args'],
  additionalProperties: false,
};

/**
 * Get the profiler-cli command line out of the tool input, or null if it
 * isn't there.
 */
export function getProfilerCliArgsFromInput(input: unknown): string | null {
  const args = (input as { args?: unknown } | null)?.args;
  return typeof args === 'string' ? args : null;
}

/**
 * Get the profiler-cli command line out of a tool call, or null if the model
 * called another tool or passed something else.
 */
export function getProfilerCliArgs(
  toolName: string,
  input: unknown
): string | null {
  return toolName === PROFILER_CLI_TOOL_NAME
    ? getProfilerCliArgsFromInput(input)
    : null;
}
