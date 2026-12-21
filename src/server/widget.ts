// Widgets as `ui://` resources (docs/sdk-design.md §4.2, §5) and the request-time registration checks (§2.3).
/// <reference path="./virtual-assets.d.ts" />

import assets from "virtual:hitch/assets";
import {
  type McpUiAppResourceConfig,
  RESOURCE_MIME_TYPE,
  registerAppResource,
} from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { withDisplayModes } from "../core/display-modes";
import { isDevelopment } from "./context";
import type { WidgetDefinition } from "./tool";

/** `_meta.ui` of a widget resource, typed by ext-apps so a misspelled field doesn't compile. */
type ResourceUi = NonNullable<NonNullable<McpUiAppResourceConfig["_meta"]>["ui"]>;
type ResourceCsp = NonNullable<ResourceUi["csp"]>;

/** The read content item's `_meta` (ADR 0041). */
type ReadMeta = {
  ui: ResourceUi;
  "openai/ui"?: OpenAiUi;
};

/** ChatGPT's key (ADR 0041): its MCP extensions type both fields "inline" | "fullscreen". No official package types it. */
type OpenAiUi = {
  availableDisplayModes?: ("inline" | "fullscreen")[];
  preferredDisplayMode?: "fullscreen";
};

/** A widget that passed the checks, ready to register on a per-request server. */
export interface WidgetResource {
  name: string;
  uri: string;
  html: string;
  /** The resources/list entry's `_meta`: registerAppResource's config. */
  meta: { ui: ResourceUi };
  /** The resources/read content item's `_meta`. */
  readMeta: ReadMeta;
}

export type WidgetChecks =
  | { ok: true; resources: WidgetResource[] }
  | { ok: false; status: 500; message: string };

function resourceUi(definition: WidgetDefinition): ResourceUi {
  const declared = definition.csp ?? {};
  const csp: ResourceCsp = {};
  for (const field of [
    "resourceDomains",
    "connectDomains",
    "frameDomains",
    "baseUriDomains",
  ] as const) {
    const domains = declared[field];
    if (domains !== undefined && domains.length > 0) csp[field] = domains;
  }
  return {
    ...(Object.keys(csp).length > 0 && { csp }),
    ...(definition.permissions !== undefined && { permissions: definition.permissions }),
    ...(definition.prefersBorder !== undefined && { prefersBorder: definition.prefersBorder }),
  };
}

/** Adds the display-mode fields to `ui` and ChatGPT's key, as copies; ChatGPT's list leaves "pip" out. */
function readMeta(definition: WidgetDefinition, ui: ResourceUi): ReadMeta {
  const { displayModes, preferredDisplayMode } = definition;
  const openAi: OpenAiUi = {};
  if (displayModes !== undefined) {
    const inChatGpt = displayModes.filter((mode) => mode !== "pip");
    if (inChatGpt.length > 0) openAi.availableDisplayModes = inChatGpt;
  }
  if (preferredDisplayMode !== undefined) openAi.preferredDisplayMode = preferredDisplayMode;
  const withModes: ResourceUi = {
    ...ui,
    ...(displayModes !== undefined && { availableDisplayModes: [...displayModes] }),
    ...(preferredDisplayMode !== undefined && { preferredDisplayMode }),
  };
  return Object.keys(openAi).length > 0
    ? { ui: withModes, "openai/ui": openAi }
    : { ui: withModes };
}

function configError(message: string): WidgetChecks {
  return { ok: false, status: 500, message: `Hitch configuration error: ${message}` };
}

function runChecks(
  appName: string,
  widgets: ReadonlyMap<string, WidgetDefinition>,
  env: unknown,
): WidgetChecks {
  const bindings = (env ?? {}) as { HITCH_APP_NAME?: unknown };
  const development = isDevelopment(env);

  const boundName = bindings.HITCH_APP_NAME;
  if (boundName !== undefined && boundName !== appName) {
    return configError(
      `HITCH_APP_NAME is ${JSON.stringify(boundName)} but createApp({ name }) is ${JSON.stringify(appName)}; they must match.`,
    );
  }

  const resources: WidgetResource[] = [];
  for (const [name, definition] of widgets) {
    const entry = assets.widgets[name];
    if (entry === undefined) {
      const message = `widget "${name}" is registered in app "${appName}" but missing from the build's asset map.`;
      if (!development) return configError(message);
      console.warn(`Hitch: ${message} It is not served.`);
      continue;
    }
    const ui = resourceUi(definition);
    resources.push({
      name,
      uri: `ui://${appName}/${name}`,
      html:
        definition.displayModes === undefined
          ? entry.html
          : withDisplayModes(entry.html, definition.displayModes),
      meta: { ui },
      readMeta: readMeta(definition, ui),
    });
  }
  return { ok: true, resources };
}

/**
 * Returns the app's request-time check (docs/sdk-design.md §2.3). The result depends only on the app and its
 * bindings, so it is computed once per `env` object; widgets are registered at module load.
 */
export function createWidgetChecker(
  appName: string,
  widgets: ReadonlyMap<string, WidgetDefinition>,
): (env: unknown) => WidgetChecks {
  const memo = new WeakMap<object, WidgetChecks>();
  return (env) => {
    if (typeof env !== "object" || env === null) return runChecks(appName, widgets, env);
    let result = memo.get(env);
    if (result === undefined) {
      result = runChecks(appName, widgets, env);
      memo.set(env, result);
    }
    return result;
  };
}

/** Registers the servable widgets as MCP Apps resources on the per-request server. */
export function registerWidgets(server: McpServer, resources: readonly WidgetResource[]): void {
  for (const { name, uri, html, meta, readMeta } of resources) {
    registerAppResource(server, name, uri, { _meta: meta }, async () => ({
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html, _meta: readMeta }],
    }));
  }
}
