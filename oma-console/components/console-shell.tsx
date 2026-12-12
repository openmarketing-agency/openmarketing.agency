/** Provides the slim object rail that every console page sits beside, and a responsive conversation panel. */

"use client";

import { createContext, Suspense, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { CircleAlert, LogOut, Maximize2, Menu, MessageSquare, Minimize2, Minus, PanelLeft, X } from "lucide-react";

import { logoutAction } from "@/app/actions/auth";
import { PreviewModal } from "@/components/preview-modal";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { CampaignChatContext, type CampaignChat } from "@/components/campaign-chat-context";
import { CrewAvatar, Cushion } from "@/components/design-system";
import { chatMinimizedCookieValue, chatPageHref, chatPagePath, chatReturnHref } from "@/lib/chat-panel";
import { RailNavigate } from "@/components/rail-navigate";
import { railDestinationOf, railGroups, type RailId } from "@/lib/console-rail";
import "./console-shell.css";

/**
 * The workspace chat beside each page, drawn as "Ask the agents" is on a campaign: OMA's face and name, soft bubbles,
 * and the saved chats under the title. The shell's own buttons take the chat to its page or fold it away.
 */
const sideChat: CampaignChat = {
  crew: [], expanded: false, toggleExpanded: () => undefined, fixed: true, heading: "Ask OMA", agentName: "OMA", face: "lead", history: true,
};

/** The rail's icons, drawn as in the design: 20px, 2px strokes (2.3 on the current page). */
const icons: Record<RailId, ReactNode> = {
  home: <>
    <path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8" />
    <path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  </>,
  campaigns: <><path d="m3 11 18-5v12L3 14v-3z" /><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6" /></>,
  approvals: <><rect x="8" y="2" width="8" height="4" rx="1" /><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" /><path d="m9 14 2 2 4-4" /></>,
  calendar: <>
    <path d="M8 2v4" /><path d="M16 2v4" /><rect width="18" height="18" x="3" y="4" rx="2" /><path d="M3 10h18" />
    <path d="M8 14h.01" /><path d="M12 14h.01" /><path d="M16 14h.01" /><path d="M8 18h.01" /><path d="M12 18h.01" /><path d="M16 18h.01" />
  </>,
  assets: <><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>,
  brand:<path d="M4 22V4a1 1 0 0 1 .4-.8A6 6 0 0 1 8 2c3 0 5 2 7.333 2q2 0 3.067-.8A1 1 0 0 1 20 4v10a1 1 0 0 1-.4.8A6 6 0 0 1 16 16c-3 0-5-2-8-2a6 6 0 0 0-4 1.528" />,
  incidents: <><circle cx="12" cy="12" r="10" /><path d="M12 8v4M12 16h.01" /></>,
  apps: <>
    <rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" />
    <rect x="14" y="14" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" />
  </>,
  mcps: <><path d="M12 22v-5M9 8V2M15 8V2" /><path d="M18 8v5a6 6 0 0 1-12 0V8z" /></>,
  settings: <>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </>,
};

// Pages that carry the open chat along when the user moves to them.
const chatless = new Set(["/apps", "/external-mcps", "/incidents"]);

type ConsoleProps = {
  email?: string; children: ReactNode; conversation?: ReactNode;
  /** The brand switcher under the logo. The layout streams it in, so the rail never waits for the workspace. */
  brand?: ReactNode;
  /** The user folded the chat away last time, as the layout read it from the cookie. */
  chatMinimized?: boolean;
};
export const ChatErrorToastContext = createContext<(message: string) => void>(() => {});

export function ConsoleShell(props: ConsoleProps) {
  const [chatError, setChatError] = useState("");
  return (
    <ChatErrorToastContext.Provider value={setChatError}>
      <PreviewModal />
      <Suspense fallback={<PathOnlyConsole {...props} />}>
        <PathAwareConsole {...props} />
      </Suspense>
      {chatError && <div className="workbench-chat-toast">
        <CircleAlert size={20} aria-hidden="true" />
        <div role="alert">
          <strong>Chat message failed</strong>
          <p>{chatError}</p>
        </div>
        <button className="ds-icon-btn" type="button" aria-label="Dismiss chat error" onClick={() => setChatError("")}>
          <X aria-hidden="true" />
        </button>
      </div>}
    </ChatErrorToastContext.Provider>
  );
}

/** While the query string loads, the path alone already fixes the layout and the current rail item. */
function PathOnlyConsole(props: ConsoleProps) {
  return <ConsoleFrame {...props} pathname={usePathname()} />;
}

function PathAwareConsole(props: ConsoleProps) {
  const pathname = usePathname();
  const params = useSearchParams();
  const chat = pathname === "/incidents" ? null : params.get("chat");
  const showSetup = pathname === "/dashboard" && params.get("setup") === "1";
  return <ConsoleFrame {...props} pathname={pathname} search={params.toString()} selectedChat={pathname.startsWith("/campaigns/") ? null : chat}
    chatLinked={Boolean(chat) || showSetup} chatRequest={chat ?? (showSetup ? "setup" : null)} />;
}

function ConsoleFrame({ email, brand, children, conversation, chatMinimized, pathname, search = "", selectedChat, chatLinked, chatRequest = null }: ConsoleProps & {
  pathname: string;
  /** The page's query string, carried to the chat page so it can come back to the same view. */
  search?: string;
  selectedChat?: string | null;
  chatLinked?: boolean;
  /** The chat a link asked for, such as `new` from "New campaign". A new request unfolds a minimized chat. */
  chatRequest?: string | null;
}) {
  const [navigationPath, setNavigationPath] = useState<string>();
  const [mobilePane, setMobilePane] = useState<{ pathname: string; chat: boolean }>();
  const [minimized, setMinimized] = useState(Boolean(chatMinimized));
  // Expanded in place: a campaign's chat takes its page until the person goes back. Desktop only. The workspace chat
  // expands to its own page instead, which has an address to keep and a Back link.
  const [expanded, setExpanded] = useState(false);
  const chatPage = pathname === chatPagePath;
  const [seenRequest, setSeenRequest] = useState(chatRequest);
  if (chatRequest !== seenRequest) {
    setSeenRequest(chatRequest);
    if (chatRequest) setMinimized(false);
  }
  // A campaign's own page holds its chat in the Overview, as "Ask the agents", a draft's editor holds a chat with the
  // agent that wrote it, and Home holds the workspace chat under the team lead's thread, so the shell leaves its own
  // chat out there.
  const campaignPage = /^\/campaigns\/[^/]+(?:\/drafts\/[^/]+)?$/.test(pathname);
  const hasConversation = Boolean(conversation) && pathname !== "/tasks" && pathname !== "/incidents" && pathname !== "/home"
    && !campaignPage;
  const chatOpen = hasConversation && (mobilePane?.pathname === pathname ? mobilePane.chat : Boolean(chatLinked) || chatPage);
  // The chat page is the chat, so it can't be folded away there.
  const folded = minimized && !chatPage;
  const back = chatPage ? chatReturnHref(new URLSearchParams(search).get("from"), selectedChat ?? null) : "";
  const backTo = railDestinationOf(back.split("?")[0]);

  function fold(next: boolean) {
    setMinimized(next);
    if (next) setExpanded(false);
    document.cookie = chatMinimizedCookieValue(next);
  }
  const active = railDestinationOf(pathname);

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 1001px)");
    const closeOnDesktop = (event: MediaQueryListEvent) => {
      if (event.matches) setNavigationPath(undefined);
    };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, []);

  function navigation(close?: (destination: string) => void) {
    return (
      <>
        <Link href="/home" className="rail-brand" aria-label="OMA home" onNavigate={close && (() => close("/home"))}>
          {/* The OMA lockup from public/; it narrows to its mark while the rail is closed. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="rail-logo" src="/oma-wordmark.svg" alt="OMA" />
        </Link>
        <RailNavigate value={close}>{brand}</RailNavigate>
        {railGroups.map((group, index) => (
          <div key={group[0].href} className="rail-group">
            {index > 0 && <span className="rail-rule" aria-hidden="true" />}
            {group.map(({ id, href, label }) => {
              const current = href === active?.href;
              return (
                <Link key={href} className="rail-item"
                  href={selectedChat && !chatless.has(href) ? { pathname: href, query: { chat: selectedChat } } : href}
                  onNavigate={close && (() => close(href))}
                  aria-current={current ? (pathname === href ? "page" : "location") : undefined}>
                  <span className="rail-icon">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={current ? 2.3 : 2}
                      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{icons[id]}</svg>
                  </span>
                  <span className="rail-label">{label}</span>
                </Link>
              );
            })}
          </div>
        ))}
        {email && <div className="rail-account">
          <span className="rail-avatar" aria-hidden="true">{email[0].toUpperCase()}</span>
          <span className="rail-label rail-email" title={email}>{email}</span>
          <form action={logoutAction} className="rail-label rail-signout">
            <button type="submit" aria-label="Sign out" title="Sign out"><LogOut size={16} aria-hidden="true" /></button>
          </form>
        </div>}
      </>
    );
  }

  return (
    <div className="workbench" data-chat-open={chatOpen} data-chat-minimized={hasConversation && folded}
      data-chat-expanded={hasConversation && (chatPage || !minimized && expanded) || undefined}>
      <nav className="rail" aria-label="Main">{navigation()}</nav>
      <div className="workbench-stage">
        <header className="workbench-bar">
          <div className="workbench-location">
            <Sheet open={navigationPath === pathname} onOpenChange={(open) => setNavigationPath(open ? pathname : undefined)}>
              <SheetTrigger asChild>
                <button type="button" className="ds-icon-btn workbench-menu" aria-label="Open navigation">
                  <Menu aria-hidden="true" />
                </button>
              </SheetTrigger>
              <SheetContent side="left" className="workbench-drawer">
                <SheetTitle className="sr-only">Console navigation</SheetTitle>
                <SheetDescription className="sr-only">Choose a workspace page.</SheetDescription>
                <nav className="rail rail-open" aria-label="Main">
                  {navigation((destination) => {
                    setMobilePane({ pathname: destination, chat: false });
                    setNavigationPath(undefined);
                  })}
                </nav>
              </SheetContent>
            </Sheet>
            {active && <span className="workbench-location-page">{active.label}</span>}
          </div>
          {hasConversation && !chatPage && (
            <Cushion type="button" size="sm" tone={chatOpen ? "white" : "sky"} className="workbench-chat-toggle"
              aria-controls="workspace-conversation" aria-expanded={chatOpen} onClick={() => setMobilePane({ pathname, chat: !chatOpen })}>
              {chatOpen ? <PanelLeft size={17} aria-hidden="true" /> : <MessageSquare size={17} aria-hidden="true" />}
              {chatOpen ? "Back to workspace" : "Open chat"}
            </Cushion>
          )}
        </header>
        <main id="main-content" tabIndex={-1} className={hasConversation ? "workbench-content" : "workbench-single"}>
          <div className="workbench-main">{children}</div>
          {hasConversation && <aside id="workspace-conversation" className="workbench-chat" aria-label="Workspace conversation">
            {/* Desktop only: fold the chat into a launcher at the bottom-right, or bring it back. The chat stays mounted. */}
            {!chatPage && <button type="button" className="workbench-chat-fold" aria-controls="workspace-conversation-body"
              aria-expanded={!minimized} aria-label={minimized ? "Open chat" : "Minimize chat"} title={minimized ? "Open chat" : "Minimize chat"}
              onClick={() => fold(!minimized)}>
              {minimized ? <>
                <CrewAvatar role="lead" size={44} title="OMA" className="workbench-chat-launcher-face" />
                <span className="workbench-chat-launcher-copy" aria-hidden="true">
                  <strong>Ask OMA</strong><span>Plan, write or check anything</span>
                </span>
                <span className="workbench-chat-launcher-go" aria-hidden="true"><MessageSquare size={18} strokeWidth={2.2} /></span>
              </> : <Minus size={18} strokeWidth={2.4} aria-hidden="true" />}
            </button>}
            {chatPage
              ? <Cushion asChild size="control" className="workbench-chat-expand"><Link href={back}>
                <Minimize2 size={16} strokeWidth={2.4} aria-hidden="true" />
                {back.startsWith("/campaigns/") ? "Back to the campaign" : `Back to ${backTo?.label.toLowerCase() ?? "the page"}`}
              </Link></Cushion>
              : !minimized && (pathname.startsWith("/campaigns/") ? (expanded
                ? <Cushion type="button" size="control" className="workbench-chat-expand" onClick={() => setExpanded(false)}>
                  <Minimize2 size={16} strokeWidth={2.4} aria-hidden="true" />Back to the campaign
                </Cushion>
                : <button type="button" className="workbench-chat-expand" aria-label="Expand chat" title="Expand chat" onClick={() => setExpanded(true)}>
                  <Maximize2 size={16} strokeWidth={2.4} aria-hidden="true" />
                </button>)
                : <Link className="workbench-chat-expand" href={chatPageHref(pathname, search, selectedChat ?? null)}
                  aria-label="Expand chat" title="Open the chat on its own page">
                  <Maximize2 size={16} strokeWidth={2.4} aria-hidden="true" />
                </Link>)}
            {/* The chat page is the chat itself, with its own big heading; beside a page the chat is a panel. */}
            <div id="workspace-conversation-body" className="workbench-chat-body">
              {chatPage ? conversation : <CampaignChatContext.Provider value={sideChat}>{conversation}</CampaignChatContext.Provider>}
            </div>
          </aside>}
        </main>
      </div>
    </div>
  );
}
