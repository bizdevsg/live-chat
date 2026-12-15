import { useEffect, useRef, useState } from "react";
import { AlertCircle, FileText, Loader2 } from "lucide-react";
import type { WidgetMessage } from "../hooks/use-conversation";
import type { SiteConfig } from "../hooks/use-widget-session";
import { RichText } from "../lib/rich-text";
import { api } from "../lib/api";
import { isNearBottom, pickScrollBehavior, shouldScrollToBottom } from "../lib/scroll";
// Imported (not referenced from /public) so Vite fingerprints it — a background swap then ships
// as a new hashed URL and browsers pick it up immediately instead of serving a stale cache.
import bgWidget from "./conversation-bg.png";

const WIDGET_SURFACE_OVERLAY = "rgba(46, 46, 46, 0.38)";

/**
 * Per-sender accent for incoming (AI / agent) bubbles. The sender name is always brand gold; what
 * tells the two apart is the bubble outline + translucent fill:
 *   - AI    → orange  (the bot / "aiName")
 *   - AGENT → green   (a human customer-service agent)
 *
 * Visitor ("you") messages never use this — their olive outline is declared in `Bubble`, so this
 * switch remains focused on distinguishing AI from the human agent.
 */
function getSenderStyle(senderType: WidgetMessage["senderType"]) {
  if (senderType === "AI") {
    return {
      name: "text-yellow-500",
      bubble: "border-orange-500 bg-orange-500/15",
      dots: "bg-orange-400",
    };
  }

  // AGENT (and any other non-AI incoming sender) → green.
  return {
    name: "text-green-500",
    bubble: "border-green-500 bg-green-500/15",
    dots: "bg-green-400",
  };
}

/** Message timestamp as "HH.mm" in Indonesian locale; "" when the date can't be parsed. */
function formatMessageTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

/**
 * One image attachment. The widget never receives a direct file URL — it swaps the attachment id
 * for a short-lived signed URL on mount, and renders nothing until that resolves (or if it fails).
 */
function ImageAttachment({ conversationId, attachment, token }: { conversationId: string; attachment: NonNullable<WidgetMessage["attachments"]>[number]; token: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => { api.get<{ url: string }>(`/api/v1/widget/conversations/${conversationId}/attachments/${attachment.id}/url`, token).then((data) => setUrl(data.url)).catch(() => setUrl(null)); }, [attachment.id, conversationId, token]);
  return url ? <img src={url} alt="Lampiran gambar" className="block max-h-64 max-w-full rounded-xl object-contain" /> : null;
}

/** A PDF attachment: a chip that fetches a short-lived signed URL on click and opens it in a new tab. */
function FileAttachment({ conversationId, attachment, token }: { conversationId: string; attachment: NonNullable<WidgetMessage["attachments"]>[number]; token: string }) {
  const [opening, setOpening] = useState(false);
  function open() {
    setOpening(true);
    api.get<{ url: string }>(`/api/v1/widget/conversations/${conversationId}/attachments/${attachment.id}/url`, token)
      .then((data) => window.open(data.url, "_blank", "noopener,noreferrer"))
      .catch(() => undefined)
      .finally(() => setOpening(false));
  }
  return (
    <button type="button" onClick={open} disabled={opening} className="flex w-full items-center gap-2 rounded-xl bg-black/20 px-3 py-2 text-left text-sm text-white disabled:opacity-60">
      <FileText className="h-5 w-5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{attachment.fileName}</span>
    </button>
  );
}

/**
 * A single message row. Everything about its layout and styling is driven by `senderType`:
 *
 *   VISITOR / CUSTOMER ("you") → right-aligned · gold "You" label · olive-outlined bubble ·
 *                                plain text (visitors can't send formatting)
 *   AI                         → left-aligned · gold name · orange-outlined bubble · rich text
 *   AGENT                      → left-aligned · gold name · green-outlined bubble  · rich text
 *   SYSTEM                     → centred "~ … ~" line, no bubble (e.g. "AI kembali membantu…")
 *
 * Incoming bubbles: name span on top, then a rounded bubble (tail at top-left via rounded-tl-md)
 * with a coloured 1px border over a 15%-opacity fill of the same colour, white body text, and a
 * dimmed white timestamp underneath. Image messages swap the roomy p-4 for tight p-1.5 so the
 * picture fills the bubble.
 */
function Bubble({ message, config, token, onResend }: { message: WidgetMessage; config: SiteConfig; token: string; onResend?: (clientMessageId: string) => void }) {
  // Visitor = the customer typing in the widget; CUSTOMER = the same person once identified.
  const isVisitor = message.senderType === "VISITOR" || message.senderType === "CUSTOMER";
  const isAi = message.senderType === "AI";
  const isSystem = message.senderType === "SYSTEM";
  const hasImage = (message.messageType === "IMAGE" || message.messageType === "FILE") && (message.attachments?.length ?? 0) > 0;
  // Only applied to incoming (AI / agent) bubbles; unused for visitor + system.
  const senderStyle = getSenderStyle(message.senderType);
  // Name above an incoming bubble: the configured AI name, or the agent's own name ("Agent" fallback).
  const senderLabel = isAi ? config.aiName : message.senderName?.trim() || "Agent";
  const messageTime = formatMessageTime(message.createdAt);

  // System messages are inline status notes, not a chat bubble.
  if (isSystem) {
    return (
      <div className="text-[11px] text-center text-zinc-500">~ {message.content} ~</div>
    );
  }

  return (
    // Visitor messages sit on the right; AI and agent both sit on the left.
    <div className={`flex ${isVisitor ? "justify-end" : "justify-start"} m-0`}>
      <div className="max-w-[82%]">
        {/* Speaker label: gold for visitor, orange for AI, green for a human agent. */}
        {isVisitor ? (
          <span className="mr-1 block text-right text-xs font-semibold text-yellow-500">You</span>
        ) : (
          <span className={`ml-1 text-xs font-semibold ${senderStyle.name}`}>{senderLabel}</span>
        )}
        <div
          className={`
            backdrop-blur-sm ${isVisitor
              ? `mt-2 rounded-2xl rounded-tr-md border border-yellow-500 bg-yellow-500/15 text-sm leading-relaxed text-white ${hasImage ? "p-1.5" : "px-4 py-3"}`
              : `mt-2 rounded-2xl rounded-tl-md border text-sm leading-relaxed text-white ${senderStyle.bubble} ${hasImage ? "p-1.5" : "p-4"}`}
            `}
        // Colour is controlled by the role: olive visitor, orange AI, green agent.
        >
          {hasImage ? <div className="grid gap-1">{message.attachments?.map((attachment) => attachment.mimeType === "application/pdf"
            ? <FileAttachment key={attachment.id} conversationId={message.conversationId} attachment={attachment} token={token} />
            : <ImageAttachment key={attachment.id} conversationId={message.conversationId} attachment={attachment} token={token} />)}</div> : null}
          {message.content?.trim() ? (
            isVisitor ? (
              // Visitor text is shown verbatim — newlines preserved, no markdown parsing.
              <span className={`whitespace-pre-wrap ${hasImage ? "block px-1.5 pb-0.5 pt-1" : ""}`}>{message.content}</span>
            ) : (
              // AI / agent replies may contain light markdown → render through RichText (inherits text-white).
              <div className={hasImage ? "px-1 pt-1.5" : ""}><RichText content={message.content} /></div>
            )
          ) : null}
        </div>
        {/* Timestamp under the bubble: dimmed grey for the visitor, dimmed white on the dark incoming bubbles. */}
        {isVisitor && message.deliveryStatus === "failed" ? (
          <div role="alert" className="mr-1 mt-2 flex items-center justify-end gap-2 text-[11px] text-red-400">
            <AlertCircle className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>Gagal terkirim</span>
            <button
              type="button"
              onClick={() => onResend?.(message.clientMessageId ?? message.id)}
              className="rounded border border-red-400/60 px-2 py-0.5 font-semibold text-red-300 hover:bg-red-400/10"
            >
              Kirim ulang
            </button>
          </div>
        ) : isVisitor && message.deliveryStatus === "sending" ? (
          <div className="mr-1 mt-2 text-right text-[11px] text-zinc-500">Mengirim…</div>
        ) : messageTime ? (
          <div className={`mt-2 text-[11px] ${isVisitor ? "mr-1 text-right text-zinc-500" : "ml-1 text-white/50"}`}>{messageTime}</div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Three bouncing dots in an incoming-style bubble, shown live while the AI or an agent is typing.
 * Reuses getSenderStyle so the placeholder matches the colour of the reply that's coming (orange
 * for AI, green for agent).
 */
function TypingBubble({ name, senderType }: { name: string; senderType: "AI" | "AGENT" }) {
  const senderStyle = getSenderStyle(senderType);

  return (
    <div className="flex justify-start">
      <div className="max-w-[80%]">
        <span className={`ml-1 text-xs font-semibold ${senderStyle.name}`}>{name}</span>
        <div className={`mt-2 flex items-center gap-1 rounded-2xl rounded-tl-md border px-4 py-3 ${senderStyle.bubble}`}>
          <span className={`h-1.5 w-1.5 animate-bounce rounded-full ${senderStyle.dots} [animation-delay:-0.3s]`} />
          <span className={`h-1.5 w-1.5 animate-bounce rounded-full ${senderStyle.dots} [animation-delay:-0.15s]`} />
          <span className={`h-1.5 w-1.5 animate-bounce rounded-full ${senderStyle.dots}`} />
        </div>
      </div>
    </div>
  );
}

/** "mm:ss" left-padded — the agent-reply countdown shown inside ConnectingAgentBadge. */
function formatRemainingTime(totalSeconds: number) {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

/**
 * Centred status pill shown while the visitor is queued waiting for a human agent to pick up.
 * `remainingSeconds` counts down to when the AI automatically resumes the conversation; null
 * hides the exact countdown and shows a vaguer "sebentar lagi" message instead.
 */
function ConnectingAgentBadge({ remainingSeconds }: { remainingSeconds: number | null }) {
  const countdown = remainingSeconds === null ? null : formatRemainingTime(remainingSeconds);

  return (
    <div
      role="status"
      aria-live="polite"
      className="mx-auto max-w-[85%] rounded-2xl border border-amber-500/20 bg-zinc-900/95 px-3 py-2 text-center text-[11px] text-zinc-300"
    >
      <div className="flex items-center justify-center gap-2">
        <Loader2 className="h-3 w-3 shrink-0 animate-spin text-amber-300" />
        <span>Sedang menghubungkan dengan agent</span>
      </div>
      <div className="mt-1 text-[10px] leading-relaxed text-zinc-400">
        {countdown
          ? `Jika agent belum membalas, AI akan membantu lagi dalam ${countdown}.`
          : "Jika agent belum membalas, AI akan membantu lagi sebentar lagi."}
      </div>
    </div>
  );
}

/**
 * The scrollable chat transcript. Renders every message as a <Bubble>, then the live indicators
 * pinned to the bottom — the "connecting to an agent" pill and the AI/agent typing bubbles — and
 * keeps the newest item in view. The subtle icon pattern behind it is `conversation-bg.png`.
 */
export function MessageList({
  messages,
  config,
  agentTyping,
  agentTypingName,
  aiTyping,
  agentConnecting,
  agentReplyRemainingSeconds,
  agentReplyTimedOut,
  visitorToken,
  onResend,
}: {
  messages: WidgetMessage[];
  config: SiteConfig;
  agentTyping: boolean;
  agentTypingName: string | null;
  aiTyping: boolean;
  agentConnecting: boolean;
  agentReplyRemainingSeconds: number | null;
  agentReplyTimedOut: boolean;
  visitorToken: string;
  onResend?: (clientMessageId: string) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  // True while the reader is following the newest message; false once they scroll up to read.
  const followingBottomRef = useRef(true);
  // Our own scrolling fires scroll events too; ignore them briefly so an in-flight smooth scroll
  // is not mistaken for the reader leaving the bottom.
  const ignoreScrollUntilRef = useRef(0);
  const firstScrollRef = useRef(true);

  function scrollToBottom(behavior: "auto" | "smooth") {
    const el = scrollRef.current;
    if (!el) return;
    ignoreScrollUntilRef.current = performance.now() + (behavior === "smooth" ? 700 : 120);
    // Scrolls THIS container only. scrollIntoView on a sentinel also scrolled every ancestor
    // (including the overflow-hidden widget shell and the host page's iframe).
    el.scrollTo({ top: el.scrollHeight, behavior });
  }

  function handleScroll() {
    const el = scrollRef.current;
    if (!el || performance.now() < ignoreScrollUntilRef.current) return;
    followingBottomRef.current = isNearBottom(el);
  }

  // A message arrived or a typing/connecting indicator toggled. Wait for the browser to lay the new
  // content out (requestAnimationFrame) before measuring, then follow it if the reader is at the bottom.
  const lastMessage = messages[messages.length - 1];
  const lastMessageIsOwn = lastMessage?.senderType === "VISITOR" || lastMessage?.senderType === "CUSTOMER";
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const frame = requestAnimationFrame(() => {
      if (!shouldScrollToBottom({ followingBottom: followingBottomRef.current, lastMessageIsOwn })) return;
      const initial = firstScrollRef.current;
      firstScrollRef.current = false;
      followingBottomRef.current = true;
      scrollToBottom(pickScrollBehavior(el, { initial }));
    });
    return () => cancelAnimationFrame(frame);
  }, [messages.length, lastMessage?.id, lastMessageIsOwn, agentTyping, agentTypingName, aiTyping, agentConnecting]);

  // Content can keep growing after the first render: a tall reply with lists, an image whose signed
  // URL resolves late, the typing bubble disappearing. Follow every height change while at the bottom.
  useEffect(() => {
    const content = contentRef.current;
    if (!content || typeof ResizeObserver === "undefined") return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (!followingBottomRef.current) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => scrollToBottom("auto"));
    });
    observer.observe(content);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <div
      ref={scrollRef}
      onScroll={handleScroll}
      className="scrollbar-thin min-h-0 flex-1 overflow-y-auto bg-cover bg-center bg-no-repeat px-4 py-4"
      style={{
        backgroundColor: "#2e2e2e",
        backgroundImage: `linear-gradient(${WIDGET_SURFACE_OVERLAY}, ${WIDGET_SURFACE_OVERLAY}), url(${bgWidget})`,
      }}
    >
      <div ref={contentRef} className="space-y-3">
        {messages.map((m) => (
          <Bubble key={m.id} message={m} config={config} token={visitorToken} onResend={onResend} />
        ))}
        {/* Bottom-pinned live state: queue pill first, then whichever side is currently typing. */}
        {agentConnecting && !agentReplyTimedOut && <ConnectingAgentBadge remainingSeconds={agentReplyRemainingSeconds} />}
        {aiTyping && <TypingBubble name={config.aiName} senderType="AI" />}
        {agentTyping && <TypingBubble name={agentTypingName?.trim() || "Agent"} senderType="AGENT" />}
        <div />
      </div>
    </div>
  );
}
