// The display mode names shared by the server's validation and, later, the widget client's parsing (A9).

import type { McpUiDisplayMode } from "@modelcontextprotocol/ext-apps";

/** Every display mode the MCP Apps draft defines, in its order. */
export const DISPLAY_MODE_VALUES: readonly McpUiDisplayMode[] = ["inline", "fullscreen", "pip"];
