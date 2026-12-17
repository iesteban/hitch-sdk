// The widget client's React context: one connection to the host for the whole component tree.

import type { Transport } from "@modelcontextprotocol/client";
import {
  createContext,
  createElement,
  type ReactNode,
  useContext,
  useEffect,
  useState,
} from "react";
import { createWidget, type Widget, type WidgetOptions } from "../widget/index";

const WidgetContext = createContext<Widget | null>(null);

export interface WidgetProviderProps extends WidgetOptions {
  children?: ReactNode;
  /**
   * Passed to connect(). Tests pass the test host's transport; a widget leaves it out. Only the first
   * connect() uses a transport: later calls return its promise, so a changed prop is ignored.
   */
  transport?: Transport;
}

/** One connection to the host for the whole component tree. Mount it once at the root. */
export function WidgetProvider({
  children,
  transport,
  ...options
}: WidgetProviderProps): ReactNode {
  const [widget] = useState(() => createWidget(options));
  useEffect(() => {
    // Never closed on unmount: connect() is idempotent, so StrictMode's double mount reuses the
    // connection. A failure lands in the state's connectionError; here it is only not left unhandled.
    widget.connect(transport).catch(() => {});
  }, [widget, transport]);
  return createElement(WidgetContext.Provider, { value: widget }, children);
}

/** The widget client from the nearest WidgetProvider. */
export function useWidget(): Widget {
  const widget = useContext(WidgetContext);
  if (!widget) {
    throw new Error(
      '@hitchapps/sdk: the widget hooks (useWidget, useCallTool, useToolInput, ...) must be used inside <WidgetProvider>. Wrap your widget\'s root component in <WidgetProvider name="..."> where you render it.',
    );
  }
  return widget;
}
