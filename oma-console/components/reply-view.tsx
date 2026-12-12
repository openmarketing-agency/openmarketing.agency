"use client";

/**
 * Draws the OpenUI program of a team-lead reply with the reply library. A program that draws nothing once the reply
 * is complete, or that throws while drawing, leaves one plain line instead: the person never sees its source.
 */

import { ThemeProvider } from "@openuidev/dashboard-library";
import { Renderer, type OpenUIError, type ParseResult } from "@openuidev/react-lang";
import { Component, useCallback, useState, type ReactNode } from "react";

import { analyticsTheme } from "@/lib/analytics-theme";
import { replyLibrary } from "@/lib/reply-library";

const unshown = "This part of the reply couldn’t be shown.";

/** The model's slips, such as a value a prop doesn't take: the program still draws, so they are warnings. */
const slipped = (errors: OpenUIError[]) => {
  if (errors.length) console.warn("[reply]", errors.map(({ source, code, message }) => `${source}/${code}: ${message}`).join("\n"));
};

class DrawGuard extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? <p className="rb-note">{unshown}</p> : this.props.children;
  }
}

export function ReplyView({ source, streaming }: { source: string; streaming: boolean }) {
  const [empty, setEmpty] = useState(false);
  const parsed = useCallback((result: ParseResult | null) => setEmpty(!result?.root), []);
  if (!streaming && empty) return <p className="rb-note">{unshown}</p>;
  return <div className="rb-reply">
    {/* A finished program gets a fresh guard, so a slip while it streamed in does not hide it. */}
    <DrawGuard key={streaming ? "streaming" : source}>
      {/* Charts and numbers draw in the Harbor theme campaign Results use. */}
      <ThemeProvider lightTheme={analyticsTheme}>
        <Renderer response={source} library={replyLibrary} isStreaming={streaming} publishObservability={false} onParseResult={parsed} onError={slipped} />
      </ThemeProvider>
    </DrawGuard>
  </div>;
}
