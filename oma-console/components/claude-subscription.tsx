/** Guides an owner through using a Claude Pro or Max plan: Claude Code's `claude setup-token` runs on
 *  their own computer, in Anthropic's client, and the token it prints is saved as the Anthropic key. */

"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

/** Claude Code's documented installers. */
const INSTALLERS = [
  { label: "macOS, Linux, or WSL", command: "curl -fsSL https://claude.ai/install.sh | bash" },
  { label: "Windows PowerShell", command: "irm https://claude.ai/install.ps1 | iex" },
] as const;

/** Anthropic setup-tokens; Hermes sends these as subscription OAuth rather than as an API key. */
export const CLAUDE_TOKEN_PREFIX = "sk-ant-oat";

export function ClaudeSubscriptionGuide({ id }: { id: string }) {
  const [hasClaudeCode, setHasClaudeCode] = useState<boolean>();
  return (
    <div className="claude-guide" id={id}>
      <p>Use your Claude Pro or Max plan instead of an API key. This needs extra usage credits on your Claude plan.</p>
      <div className="claude-guide-choice" role="group" aria-label="Is Claude Code installed on your computer?">
        <Button type="button" size="sm" variant={hasClaudeCode === true ? "default" : "outline"}
          aria-pressed={hasClaudeCode === true} onClick={() => setHasClaudeCode(true)}>I have Claude Code</Button>
        <Button type="button" size="sm" variant={hasClaudeCode === false ? "default" : "outline"}
          aria-pressed={hasClaudeCode === false} onClick={() => setHasClaudeCode(false)}>Install Claude Code</Button>
      </div>
      {hasClaudeCode === false && (
        <>
          <ol>
            <li>Install Claude Code on the computer you’re using now:
              {INSTALLERS.map((installer) => <Command key={installer.label} label={installer.label} command={installer.command} />)}
            </li>
            <li>Open a new terminal and check it works: <Command label="Check" command="claude --version" /></li>
          </ol>
          <Button type="button" size="sm" variant="outline" onClick={() => setHasClaudeCode(true)}>It’s installed, continue</Button>
        </>
      )}
      {hasClaudeCode === true && (
        <ol>
          <li>In a terminal on your computer, run this and sign in with your Claude account in the browser that opens:
            <Command label="Sign in" command="claude setup-token" />
          </li>
          <li>Copy the long-lived token it prints. It starts with <code>{CLAUDE_TOKEN_PREFIX}</code>.</li>
          <li>Paste it into the key field below, then save.</li>
        </ol>
      )}
    </div>
  );
}

function Command({ label, command }: { label: string; command: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }
  return (
    <span className="claude-command">
      <span className="claude-command-label">{label}</span>
      <code>{command}</code>
      <Button type="button" size="sm" variant="ghost" onClick={copy} aria-label={`Copy ${command}`}>
        {copied ? "Copied" : "Copy"}
      </Button>
    </span>
  );
}
