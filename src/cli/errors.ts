/** A refusal the developer can act on: printed on stderr, exit code 1. */
export class CliError extends Error {}

/**
 * The message for an unexpected failure of `hitch <command>`: every non-empty secret (the token,
 * which a raw error such as a path error can carry) is replaced by `[token]`, and every value of
 * `values` (a secret value) by `[value]`.
 */
export function failureMessage(
  command: string,
  error: unknown,
  secrets: readonly (string | undefined)[],
  values: readonly string[] = [],
): string {
  let message = error instanceof Error ? error.message : String(error);
  for (const secret of secrets) {
    if (secret) message = message.replaceAll(secret, "[token]");
  }
  for (const value of values) {
    if (value) message = message.replaceAll(value, "[value]");
  }
  return `hitch ${command} failed: ${message}`;
}
