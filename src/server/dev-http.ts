// The development-mode HTTP rules: loopback-only Host and Origin, and CORS for a browser host on
// loopback (docs/sdk-design.md §11). Nothing here is public, and a deployed app never runs it.
import {
  hostHeaderValidationResponse,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  originValidationResponse,
} from "@modelcontextprotocol/server";

const ALLOW_METHODS = "GET, POST, DELETE, OPTIONS";
const ALLOW_HEADERS = [
  "content-type",
  "accept",
  "authorization",
  "mcp-protocol-version",
  "mcp-session-id",
  "mcp-method",
  "mcp-name",
];
const EXPOSE_HEADERS = "mcp-session-id";

/** 403 when Host isn't loopback, or Origin is present and isn't loopback (MCP SDK helpers); undefined otherwise. */
export function rejectNonLoopback(request: Request): Response | undefined {
  // A Request built in code carries no Host header; its URL's host stands in for it.
  const hostChecked =
    request.headers.get("host") === null
      ? new Request(request.url, { headers: { host: new URL(request.url).host } })
      : request;
  return (
    hostHeaderValidationResponse(hostChecked, localhostAllowedHostnames()) ??
    originValidationResponse(request, localhostAllowedOrigins())
  );
}

function corsHeaders(origin: string): Headers {
  const headers = new Headers();
  headers.set("access-control-allow-origin", origin);
  headers.set("access-control-expose-headers", EXPOSE_HEADERS);
  headers.append("vary", "Origin");
  return headers;
}

/** The answer to a CORS preflight from a loopback origin: 204 with the allow headers below. */
export function loopbackPreflight(request: Request): Response {
  const origin = request.headers.get("origin");
  if (!origin) return new Response(null, { status: 204 });
  const headers = corsHeaders(origin);
  headers.set("access-control-allow-methods", ALLOW_METHODS);
  const requested = request.headers.get("access-control-request-headers");
  // Echoing the requested headers is what lets the transport's dynamic Mcp-Param-* headers and Last-Event-ID through.
  const allowed = new Map<string, string>();
  for (const name of [...ALLOW_HEADERS, ...(requested?.split(",") ?? [])]) {
    const trimmed = name.trim();
    if (trimmed !== "" && !allowed.has(trimmed.toLowerCase()))
      allowed.set(trimmed.toLowerCase(), trimmed);
  }
  headers.set("access-control-allow-headers", [...allowed.values()].join(", "));
  return new Response(null, { status: 204, headers });
}

/** response with Access-Control-Allow-Origin echoing a loopback Origin and Vary: Origin; unchanged without Origin. */
export function withLoopbackCors(request: Request, response: Response): Response {
  const origin = request.headers.get("origin");
  if (!origin) return response;
  const cors = corsHeaders(origin);
  const headers = new Headers(response.headers);
  cors.forEach((value, name) => {
    if (name === "vary") headers.append(name, value);
    else headers.set(name, value);
  });
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
