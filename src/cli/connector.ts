/** The connector URL `https://<name>.<host>/mcp`, host in lowercase DNS labels, no port or user info. */
export const CONNECTOR_URL = /^https:\/\/([a-z0-9-]+)\.([a-z0-9-]+(?:\.[a-z0-9-]+)*)\/mcp$/;

/** Whether `url` is the connector URL of the app called `name`. */
export function isConnectorUrlOf(name: string, url: string): boolean {
  return CONNECTOR_URL.exec(url)?.[1] === name;
}

/** The warning for a deploy or rollback that changes the auth mode, or `null` when it doesn't. */
export function authChangeWarning(
  previous: string | null,
  current: string | undefined,
): string | null {
  if (previous === null || previous === current) return null;
  return `Warning: the auth mode changed from "${previous}" to "${current}", so every user has to reconnect: remove the connector in Claude or ChatGPT and add it again.\n`;
}
