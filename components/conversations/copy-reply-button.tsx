"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

/**
 * Copies a drafted reply to the clipboard so the owner can paste and post it themselves. The app never posts
 * (SPEC security 1). Falls back to selecting the text when the clipboard API isn't available.
 */
export function CopyReplyButton({ text, textareaId }: { text: string; textareaId: string }) {
  const [status, setStatus] = useState<"idle" | "copied" | "select">("idle");

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("copied");
    } catch {
      const el = document.getElementById(textareaId);
      if (el instanceof HTMLTextAreaElement) {
        el.focus();
        el.select();
      }
      setStatus("select");
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" size="sm" variant="outline" onClick={copy}>
        Copy reply
      </Button>
      <span role="status" className="text-xs text-muted-foreground">
        {status === "copied" ? "Copied. Paste it in the thread and post it yourself." : status === "select" ? "Selected. Press Ctrl+C (or Cmd+C) to copy." : ""}
      </span>
    </div>
  );
}
