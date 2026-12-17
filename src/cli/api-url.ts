import { CliError } from "./errors";

export const DEFAULT_API_URL = "https://app.hitchhub.org/api";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The deploy API URL: `HITCH_API_URL` or the default, normalized to `origin + pathname` without
 * trailing slashes, so it is one stable credentials key per server. The URL receives the token, so
 * only `https:` is accepted, plus `http:` on loopback for a dashboard run locally; user info, a
 * query and a hash are refused.
 */
export function resolveApiUrl(env: Record<string, string | undefined>): string {
  const raw = env.HITCH_API_URL;
  if (raw === undefined || raw === "") return DEFAULT_API_URL;
  let url: URL | undefined;
  try {
    url = new URL(raw);
  } catch {
    url = undefined;
  }
  // Never echo user info: show the URL rebuilt without it, or nothing when it can't be parsed.
  const shown = url
    ? `${url.protocol}//${url.host}${url.pathname}${url.search ? "?..." : ""}${url.hash ? "#..." : ""}`
    : raw.includes("@")
      ? "(not a URL)"
      : raw;
  const refusal = `HITCH_API_URL must be an https:// URL without user info, query or hash (http:// only for localhost, 127.0.0.1 or [::1]), but it is ${JSON.stringify(shown)}.`;
  if (!url) throw new CliError(refusal);
  const allowed =
    url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname));
  if (!allowed || url.username || url.password || url.search || url.hash) {
    throw new CliError(refusal);
  }
  return (url.origin + url.pathname).replace(/\/+$/, "");
}
