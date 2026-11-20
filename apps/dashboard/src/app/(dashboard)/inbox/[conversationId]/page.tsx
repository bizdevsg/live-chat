"use client";

import Link from "next/link";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiClient, ApiError } from "@/lib/api-client";
import { useConversationRealtimeStore } from "@/lib/conversation-realtime-store";
import { stopNewMessagesNotificationSound } from "@/lib/notification-sounds";
import { renderTemplateVariables } from "@/lib/template-variables";
import { getDashboardSocket } from "@/lib/socket";
import { useAuthStore } from "@/lib/auth-store";
import { useToast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { Textarea, Input, Label } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Modal } from "@/components/ui/modal";
import { cn } from "@/components/ui/cn";
import { AutoReturnCountdown } from "@/components/inbox/auto-return-countdown";
import { RichText } from "@/components/inbox/rich-text";
import { Permission } from "@/lib/permissions";
import type { ConversationDetail, MessageItem, MessageReceiptItem } from "@/lib/types";
import { ArrowRightLeft, Download, FileText, ImagePlus, PanelRightClose, PanelRightOpen, Send, Ticket, X } from "lucide-react";
import { AGENT_MESSAGE_MAX } from "@solidchat/shared";

const ALLOWED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "application/pdf"];
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/** Agent reply cap (higher than the customer's 512: replies carry explanations, templates and suggested replies). Over the cap the text stays but cannot be sent. */
const REPLY_MAX_LENGTH = AGENT_MESSAGE_MAX;
/** From this length the counter turns yellow as a heads-up; it turns red past the cap. */
const REPLY_WARNING_LENGTH = 800;

/** A non-image (PDF) attachment: a chip that swaps the attachment id for a signed URL and opens it on click. */
function FileAttachment({ conversationId, attachment }: { conversationId: string; attachment: NonNullable<MessageItem["attachments"]>[number] }) {
  const [opening, setOpening] = useState(false);
  async function open() {
    setOpening(true);
    try {
      const { url } = await apiClient.get<{ url: string }>(`/api/v1/agent/conversations/${conversationId}/attachments/${attachment.id}/url`);
      window.open(url, "_blank", "noopener,noreferrer");
    } finally {
      setOpening(false);
    }
  }
  return (
    <button type="button" onClick={() => void open()} disabled={opening} className="flex w-full items-center gap-2 rounded-lg bg-black/20 px-3 py-2 text-left text-sm hover:bg-black/30 disabled:opacity-60">
      <FileText className="h-5 w-5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{attachment.fileName}</span>
    </button>
  );
}

function ImageAttachment({ conversationId, attachment }: { conversationId: string; attachment: NonNullable<MessageItem["attachments"]>[number] }) {
  const image = useQuery({
    queryKey: ["agent", "attachment", attachment.id],
    queryFn: () => apiClient.get<{ url: string }>(`/api/v1/agent/conversations/${conversationId}/attachments/${attachment.id}/url`),
  });

  if (!image.data?.url) return <div className="mt-2 h-36 w-56 animate-pulse rounded-xl bg-black/10" />;
  return <img src={image.data.url} alt="Lampiran gambar" className="block max-h-80 max-w-full rounded-xl object-contain" />;
}

function hasReceipt(message: Pick<MessageItem, "receipts">, readerType: string, readerId?: string | null) {
  return (
    message.receipts?.some((receipt) => receipt.readerType === readerType && (readerId === undefined || receipt.readerId === readerId)) ?? false
  );
}

function isIncomingCustomerMessage(message: Pick<MessageItem, "senderType">) {
  return message.senderType === "VISITOR" || message.senderType === "CUSTOMER";
}

function hasCustomerSeenMessage(message: Pick<MessageItem, "receipts">) {
  return hasReceipt(message, "VISITOR") || hasReceipt(message, "CUSTOMER");
}

function keepSuggestedReplyUnderAgentIdentity(reply: string, agentName?: string) {
  const normalizedAgentName = agentName?.trim();
  if (!normalizedAgentName) return reply;

  const escapedAgentName = normalizedAgentName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return reply
    .replace(/\bSolid Prime AI\b/gi, normalizedAgentName)
    .replace(new RegExp(`(saya\\s+${escapedAgentName}),?\\s*(?:sebagai\\s+)?asisten\\s+(?:AI|virtual)\\s+dari`, "gi"), "$1 dari");
}

interface ResponseTemplate {
  id: string;
  shortcut: string;
  title: string;
  content: string;
  language: string;
}

function formatMessageTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function formatTranscriptTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("id-ID", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function getLocalDateKey(value: string | Date) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;

  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatMessageDate(value: string, now = new Date()) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";

  const todayKey = getLocalDateKey(now);
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const messageDateKey = getLocalDateKey(date);

  if (messageDateKey === todayKey) return "Today";
  if (messageDateKey === getLocalDateKey(yesterday)) return "Yesterday";

  const day = String(date.getDate()).padStart(2, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  return `${day}/${month}/${date.getFullYear()}`;
}

function MessageDateSeparator({ createdAt }: { createdAt: string }) {
  const label = formatMessageDate(createdAt);
  if (!label) return null;

  return (
    <div className="flex justify-center py-1" role="separator" aria-label={label}>
      <span className="rounded-lg border border-ink-600/80 bg-ink-800/95 px-3 py-1 text-[11px] font-medium text-zinc-300 shadow-sm">
        {label}
      </span>
    </div>
  );
}

function getTranscriptSender(message: MessageItem, visitorName?: string | null) {
  if (message.isInternal) return "Catatan Internal";
  if (isIncomingCustomerMessage(message)) return visitorName?.trim() || "Customer";
  if (message.senderType === "AI") return "Solid Prime AI";
  if (message.senderType === "SYSTEM") return "Sistem";
  return message.senderName?.trim() || "Agent";
}

function buildTranscript(messages: MessageItem[], visitorName?: string | null) {
  return messages
    .map((message) => {
      const attachmentText = message.attachments?.length
        ? `\n[Lampiran: ${message.attachments.map((attachment) => attachment.fileName).join(", ")}]`
        : "";
      const content = message.content.trim() || (attachmentText ? "[Pesan tanpa teks]" : "");
      return `[${formatTranscriptTime(message.createdAt)}] ${getTranscriptSender(message, visitorName)}${message.isInternal ? " (internal)" : ""}: ${content}${attachmentText}`;
    })
    .join("\n\n");
}

function appendRealtimeMessage(detail: ConversationDetail | undefined, message: MessageItem) {
  if (!detail) return detail;
  if (detail.messages.some((item) => item.id === message.id)) return detail;

  return {
    ...detail,
    conversation: {
      ...detail.conversation,
      lastMessageAt: message.createdAt,
    },
    messages: [...detail.messages, message],
  };
}

function applyRealtimeReceipt(
  detail: ConversationDetail | undefined,
  payload: { messageId: string; readBy?: string; readerId?: string | null },
) {
  if (!detail || !payload.readBy) return detail;
  const readBy = payload.readBy;

  return {
    ...detail,
    messages: detail.messages.map((message) => {
      if (message.id !== payload.messageId) return message;
      if (hasReceipt(message, readBy, payload.readerId)) return message;

      const nextReceipt: MessageReceiptItem = {
        id: `${payload.messageId}:${readBy}:${payload.readerId ?? "unknown"}`,
        readerType: readBy,
        readerId: payload.readerId ?? null,
        readAt: new Date().toISOString(),
      };

      return {
        ...message,
        receipts: [...(message.receipts ?? []), nextReceipt],
      };
    }),
  };
}

function MessageBubble({ message, showSeen, visitorName }: { message: MessageItem; showSeen?: boolean; visitorName?: string }) {
  const mine = message.senderType === "AGENT";
  const isAi = message.senderType === "AI";
  const isVisitor = isIncomingCustomerMessage(message);
  const isSystem = message.senderType === "SYSTEM" || message.messageType === "SYSTEM";
  const isSuggestion = message.messageType === "AI_SUGGESTION";
  const isNote = message.messageType === "INTERNAL_NOTE";
  const hasImage = (message.messageType === "IMAGE" || message.messageType === "FILE") && (message.attachments?.length ?? 0) > 0;
  const messageTime = formatMessageTime(message.createdAt);
  // Keep the dashboard's agent-on-the-right reading direction, while using the widget's
  // role colours: visitor = olive, AI = orange, agent = green.
  const senderLabel = isAi
    ? "Solid Prime AI"
    : isVisitor
      ? message.senderName?.trim() || visitorName?.trim() || "Visitor"
      : message.senderName?.trim() || "You";
  const senderStyle = isAi
    ? "text-orange-500"
    : isVisitor
      ? "text-green-500"
      : "text-yellow-500";
  const bubbleStyle = isAi
    ? "border-orange-500 bg-orange-500/15"
    : isVisitor
      ? "border-green-500/80 bg-green-500/15"
      : "border-yellow-500 bg-yellow-500/15";

  if (isNote) {
    return (
      <div className="mx-auto max-w-md rounded-lg border border-amber-700/40 bg-amber-900/20 px-3 py-2 text-xs text-amber-300">
        <span className="font-semibold">Internal note:</span>
        <div className="mt-1"><RichText content={message.content} /></div>
      </div>
    );
  }
  if (isSuggestion) {
    return (
      <div className="mx-auto max-w-md rounded-lg border border-blue-700/40 bg-blue-900/20 px-3 py-2 text-xs text-blue-300">
        <span className="font-semibold">AI Suggested Reply:</span>
        <div className="mt-1"><RichText content={message.content} /></div>
      </div>
    );
  }
  if (isSystem) {
    return (
      <div className="mx-auto max-w-md rounded-xl bg-ink-700 px-4 py-2 text-center">
        <div className="text-xs text-zinc-300">{message.content}</div>
        {messageTime ? <div className="mt-1 text-[10px] text-zinc-500">{messageTime}</div> : null}
      </div>
    );
  }

  return (
    <div className={`flex ${mine ? "justify-end" : "justify-start"}`}>
      <div className="max-w-[82%]">
        {/* Sender label and bubble border use the same colour, matching the widget conversation. */}
        <div className={`px-1 text-xs font-semibold ${senderStyle} ${mine ? "text-right" : "text-left"}`}>{senderLabel}</div>
        <div
          className={`mt-2 rounded-xl border text-sm leading-relaxed text-white backdrop-blur-[2px] ${hasImage ? "p-1.5" : "px-4 py-3"} ${mine ? "rounded-br-sm" : "rounded-tl-md"} ${bubbleStyle}`}
        >
          {hasImage ? <div className="grid gap-1">{message.attachments?.map((attachment) => (
            attachment.mimeType === "application/pdf"
              ? <FileAttachment key={attachment.id} conversationId={message.conversationId} attachment={attachment} />
              : <ImageAttachment key={attachment.id} conversationId={message.conversationId} attachment={attachment} />
          ))}</div> : null}
          {message.content?.trim() ? (
            isVisitor ? (
              <span className={`whitespace-pre-wrap ${hasImage ? "block px-1.5 pb-0.5 pt-1" : ""}`}>{message.content}</span>
            ) : (
              <div className={hasImage ? "px-1 pt-1.5" : ""}><RichText content={message.content} /></div>
            )
          ) : null}
        </div>
        <div className={`mt-2 flex items-center gap-2 text-[11px] ${mine ? "justify-end text-zinc-500" : "justify-start text-white/50"}`}>
          {messageTime ? <span>{messageTime}</span> : null}
          {mine && showSeen ? <span>Seen</span> : null}
        </div>
      </div>
    </div>
  );
}

export default function ConversationDetailPage() {
  const { conversationId } = useParams<{ conversationId: string }>();
  const queryClient = useQueryClient();
  const toast = useToast();
  const user = useAuthStore((s) => s.user);
  const hasPermission = useAuthStore((s) => s.hasPermission);
  const setActiveConversation = useConversationRealtimeStore((s) => s.setActiveConversation);
  const markUnread = useConversationRealtimeStore((s) => s.markUnread);
  const clearUnread = useConversationRealtimeStore((s) => s.clearUnread);
  const [isHydrated, setIsHydrated] = useState(false);
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState("");
  const [transferOpen, setTransferOpen] = useState(false);
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [rightOpen, setRightOpen] = useState(true);
  const [visitorTyping, setVisitorTyping] = useState(false);
  const [aiTyping, setAiTyping] = useState(false);
  const [pendingImage, setPendingImage] = useState<{ file: File; previewUrl: string } | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const typingStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const agentReadMessageIdsRef = useRef(new Set<string>());

  useEffect(() => {
    if (!pendingImage) return;
    return () => URL.revokeObjectURL(pendingImage.previewUrl);
  }, [pendingImage]);

  const detailQuery = useQuery({
    queryKey: ["agent", "conversation", conversationId],
    queryFn: () => apiClient.get<ConversationDetail>(`/api/v1/agent/conversations/${conversationId}`),
  });
  const templatesQuery = useQuery({
    queryKey: ["response-templates"],
    queryFn: () => apiClient.get<ResponseTemplate[]>("/api/v1/admin/templates"),
  });
  const shortcutMatch = draft.match(/(?:^|\s)\/([a-z0-9_-]*)$/i);
  const shortcutQuery = shortcutMatch?.[1]?.toLowerCase() ?? null;
  const matchingTemplates = shortcutQuery === null
    ? []
    : (templatesQuery.data ?? []).filter((template) => template.shortcut.toLowerCase().startsWith(shortcutQuery));

  function insertResponseTemplate(template: ResponseTemplate) {
    // Placeholders such as {{agent}} / {{customer}} / {{greeting}} are resolved here; the stored
    // template keeps the raw placeholders (see lib/template-variables.ts).
    const currentConversation = detailQuery.data?.conversation;
    const currentLead = currentConversation?.leads?.[0];
    const content = renderTemplateVariables(template.content, {
      agentName: user?.name,
      customerName: currentConversation?.customer?.name ?? currentLead?.name,
      customerEmail: currentConversation?.customer?.email ?? currentLead?.email,
      customerPhone: currentLead?.phone,
    });
    // Function replacer so "$" sequences inside the template text are never read as replacement patterns.
    setDraft((current) => current.replace(/(^|\s)\/[a-z0-9_-]*$/i, (_match, lead: string) => `${lead}${content}`));
    toast.push(`Template /${template.shortcut} ditambahkan ke balasan.`, "success");
  }

  useEffect(() => {
    setIsHydrated(true);
  }, []);

  useEffect(() => {
    agentReadMessageIdsRef.current.clear();
    setVisitorTyping(false);
    setAiTyping(false);
    setActiveConversation(conversationId);
    clearUnread(conversationId);
    return () => setActiveConversation(null);
  }, [conversationId, clearUnread, setActiveConversation]);

  useEffect(() => {
    const socket = getDashboardSocket();
    const joinConversation = () => {
      socket.emit("conversation:join", { conversationId });
    };
    const refetch = () => queryClient.invalidateQueries({ queryKey: ["agent", "conversation", conversationId] });
    const refetchIfCurrentConversation = (payload?: { conversationId?: string }) => {
      if (!payload?.conversationId || payload.conversationId === conversationId) {
        refetch();
      }
    };
    const markMessageRead = (message: MessageItem) => {
      if (!isIncomingCustomerMessage(message)) return;
      if (hasReceipt(message, "AGENT", user?.userId)) return;
      if (agentReadMessageIdsRef.current.has(message.id)) return;

      agentReadMessageIdsRef.current.add(message.id);
      socket.emit("message:read", { messageId: message.id });
    };
    const handleMessageCreated = (payload?: { conversationId?: string; message?: MessageItem }) => {
      if (!payload?.conversationId || payload.conversationId !== conversationId || !payload.message) return;

      queryClient.setQueryData<ConversationDetail | undefined>(
        ["agent", "conversation", conversationId],
        (current) => appendRealtimeMessage(current, payload.message!),
      );

      if (payload.message.senderType === "AI") setAiTyping(false);
      if (payload.message.senderType === "VISITOR" || payload.message.senderType === "CUSTOMER") {
        setVisitorTyping(false);
        if (document.visibilityState === "visible" && document.hasFocus()) {
          clearUnread(conversationId);
          markMessageRead(payload.message);
        } else {
          markUnread(conversationId);
        }
      }
    };
    const handleMessageUpdated = (payload?: { conversationId?: string; messageId?: string; readBy?: string; readerId?: string | null }) => {
      if (!payload?.messageId) return;
      if (payload.conversationId && payload.conversationId !== conversationId) return;
      if (payload.readBy === "AGENT") {
        agentReadMessageIdsRef.current.add(payload.messageId);
        clearUnread(conversationId);
      }

      queryClient.setQueryData<ConversationDetail | undefined>(
        ["agent", "conversation", conversationId],
        (current) => applyRealtimeReceipt(current, { messageId: payload.messageId!, readBy: payload.readBy, readerId: payload.readerId }),
      );
    };
    const handleTypingUpdated = (payload?: { from?: string; typing?: boolean }) => {
      if (!payload?.from) return;
      if (payload.from === "VISITOR") setVisitorTyping(!!payload.typing);
      if (payload.from === "AI") setAiTyping(!!payload.typing);
    };

    if (socket.connected) joinConversation();
    socket.on("connect", joinConversation);
    socket.on("message:created", handleMessageCreated);
    socket.on("message:updated", handleMessageUpdated);
    socket.on("typing:updated", handleTypingUpdated);
    socket.on("conversation:updated", refetchIfCurrentConversation);
    socket.on("conversation:assigned", refetchIfCurrentConversation);

    return () => {
      if (socket.connected) {
        socket.emit("conversation:leave", { conversationId });
      }
      socket.off("connect", joinConversation);
      socket.off("message:created", handleMessageCreated);
      socket.off("message:updated", handleMessageUpdated);
      socket.off("typing:updated", handleTypingUpdated);
      socket.off("conversation:updated", refetchIfCurrentConversation);
      socket.off("conversation:assigned", refetchIfCurrentConversation);
    };
  }, [conversationId, clearUnread, markUnread, queryClient, user?.userId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [detailQuery.data?.messages.length]);

  useEffect(() => {
    return () => {
      if (typingStopTimerRef.current) clearTimeout(typingStopTimerRef.current);
      getDashboardSocket().emit("typing:stop", { conversationId });
    };
  }, [conversationId]);

  const visibleMessages = useMemo(() => detailQuery.data?.messages ?? [], [detailQuery.data]);
  const lastSeenAgentMessageId = useMemo(() => {
    const latestOwnMessage = [...visibleMessages].reverse().find((message) => message.senderType === "AGENT" && !message.isInternal);
    if (!latestOwnMessage || !hasCustomerSeenMessage(latestOwnMessage)) return null;
    return latestOwnMessage.id;
  }, [visibleMessages]);

  useEffect(() => {
    const markVisibleMessagesAsRead = () => {
      if (document.visibilityState !== "visible" || !document.hasFocus()) return;

      const socket = getDashboardSocket();
      const unreadIncomingMessages = visibleMessages.filter((message) => isIncomingCustomerMessage(message) && !hasReceipt(message, "AGENT", user?.userId));
      if (unreadIncomingMessages.length === 0) return;

      clearUnread(conversationId);
      for (const message of unreadIncomingMessages) {
        if (agentReadMessageIdsRef.current.has(message.id)) continue;
        agentReadMessageIdsRef.current.add(message.id);
        socket.emit("message:read", { messageId: message.id });
      }
    };

    markVisibleMessagesAsRead();
    window.addEventListener("focus", markVisibleMessagesAsRead);
    document.addEventListener("visibilitychange", markVisibleMessagesAsRead);
    return () => {
      window.removeEventListener("focus", markVisibleMessagesAsRead);
      document.removeEventListener("visibilitychange", markVisibleMessagesAsRead);
    };
  }, [clearUnread, conversationId, user?.userId, visibleMessages]);

  function useActionMutation(path: string, method: "post" = "post") {
    return useMutation({
      mutationFn: (body?: unknown) => apiClient[method]<unknown>(path, body),
      onSuccess: () => queryClient.invalidateQueries({ queryKey: ["agent", "conversation", conversationId] }),
      onError: (err) => toast.push(err instanceof ApiError ? err.message : "Aksi gagal.", "error"),
    });
  }

  const sendMessage = useActionMutation(`/api/v1/agent/conversations/${conversationId}/messages`);
  const uploadImage = useMutation({
    mutationFn: ({ file, content }: { file: File; content: string }) => {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("content", content);
      formData.append("clientMessageId", crypto.randomUUID());
      return apiClient.upload(`/api/v1/agent/conversations/${conversationId}/images`, formData);
    },
    onSuccess: () => {
      setPendingImage(null);
      setDraft("");
      if (imageInputRef.current) imageInputRef.current.value = "";
      queryClient.invalidateQueries({ queryKey: ["agent", "conversation", conversationId] });
      toast.push("Gambar berhasil dikirim.", "success");
    },
    onError: (err) => toast.push(err instanceof ApiError ? err.message : "Gagal mengunggah gambar.", "error"),
  });
  const sendNote = useActionMutation(`/api/v1/agent/conversations/${conversationId}/internal-notes`);
  const accept = useActionMutation(`/api/v1/agent/conversations/${conversationId}/accept`);
  const takeover = useActionMutation(`/api/v1/agent/conversations/${conversationId}/takeover`);
  const returnToAi = useActionMutation(`/api/v1/agent/conversations/${conversationId}/return-to-ai`);
  const resolve = useActionMutation(`/api/v1/agent/conversations/${conversationId}/resolve`);
  const reopen = useActionMutation(`/api/v1/agent/conversations/${conversationId}/reopen`);
  const transfer = useActionMutation(`/api/v1/agent/conversations/${conversationId}/transfer`);
  const suggestedReply = useMutation({
    mutationFn: () => apiClient.post<{ reply: string }>(`/api/v1/agent/conversations/${conversationId}/suggested-reply`),
    onSuccess: ({ reply }) => {
      setDraft(keepSuggestedReplyUnderAgentIdentity(reply, user?.name));
      toast.push("Suggested reply sudah dimasukkan ke kolom balasan.", "success");
    },
    onError: (err) => toast.push(err instanceof ApiError ? err.message : "Gagal membuat suggested reply.", "error"),
  });
  const refreshSummary = useActionMutation(`/api/v1/agent/conversations/${conversationId}/summary`);

  if (detailQuery.isLoading) return <div className="flex-1 p-6 text-sm text-zinc-500">Memuat conversation...</div>;
  if (!detailQuery.data) return <div className="flex-1 p-6 text-sm text-red-400">Conversation tidak ditemukan.</div>;

  const { conversation, summary, recentAiRuns, agentReplyDeadlineAt } = detailQuery.data;
  const visitorName = conversation.customer?.name?.trim() || conversation.leads?.[0]?.name?.trim() || undefined;
  const customerDisplayName = visitorName ?? "Visitor anonim";
  const transcript = buildTranscript(visibleMessages, visitorName);
  const downloadTranscript = () => {
    const safeName = customerDisplayName.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "customer";
    const transcriptHeader = [
      "TRANSKRIP PERCAKAPAN",
      `Nama: ${customerDisplayName}`,
      `Conversation ID: ${conversationId}`,
      `Diekspor: ${formatTranscriptTime(new Date().toISOString())}`,
      "",
    ].join("\n");
    const url = URL.createObjectURL(new Blob([`${transcriptHeader}\n${transcript}`], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `transkrip-${safeName}-${conversationId.slice(-6)}.txt`;
    link.click();
    URL.revokeObjectURL(url);
    toast.push("Transkrip chat berhasil diunduh.", "success");
  };
  const isMine = isHydrated && conversation.assignedAgentId === user?.userId;
  const isQueued =
    conversation.status === "QUEUED" ||
    conversation.status === "WAITING_AGENT";
  const isAiHandled = conversation.handlerType === "AI";
  const isResolved = conversation.status === "RESOLVED";
  const isClosed = conversation.status === "CLOSED";
  const isInactive = isResolved || isClosed;
  const canReply = isMine && conversation.handlerType === "HUMAN" && !isInactive;
  const canResolve = isMine && conversation.handlerType === "HUMAN" && conversation.status === "AGENT_ACTIVE";
  const replyHint = isQueued && !conversation.assignedAgentId
    ? "Take over chat ini dulu sebelum membalas."
    : !isMine && conversation.assignedAgentId
      ? "Chat ini sedang ditangani agent lain."
      : isResolved
        ? "Conversation ini sudah ditutup. Reopen dulu kalau mau membalas lagi."
        : isClosed
          ? "Conversation ini sudah di-close dan tidak bisa dibuka lagi."
          : "Chat ini harus diambil dulu sebelum bisa dibalas.";

  function stopAgentTyping() {
    if (typingStopTimerRef.current) clearTimeout(typingStopTimerRef.current);
    typingStopTimerRef.current = null;
    getDashboardSocket().emit("typing:stop", { conversationId });
  }

  function handleDraftChange(value: string) {
    setDraft(value);
    if (!canReply) return;

    if (!value.trim()) {
      stopAgentTyping();
      return;
    }

    const wasTyping = typingStopTimerRef.current !== null;
    if (!wasTyping) getDashboardSocket().emit("typing:start", { conversationId });
    if (typingStopTimerRef.current) clearTimeout(typingStopTimerRef.current);
    typingStopTimerRef.current = setTimeout(() => {
      getDashboardSocket().emit("typing:stop", { conversationId });
      typingStopTimerRef.current = null;
    }, 1500);
  }

  return (
    <>
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-600 px-4 py-3 sm:px-6">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Link
              href="/inbox"
              className="inline-flex rounded-lg border border-ink-600 bg-ink-700/70 px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-ink-600 md:hidden"
            >
              Daftar chat
            </Link>
            <Badge tone="gold">{conversation.status}</Badge>
            <Badge tone={conversation.handlerType === "AI" ? "blue" : "green"}>{conversation.handlerType}</Badge>
            {conversation.intent && <Badge>{conversation.intent}</Badge>}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {isHydrated && !isInactive && isQueued && !conversation.assignedAgentId && (
              <AutoReturnCountdown deadlineAt={agentReplyDeadlineAt} />
            )}
            {isHydrated && !isInactive && isQueued && !conversation.assignedAgentId && (
              <Button size="sm" onClick={() => accept.mutate(undefined, { onSuccess: () => stopNewMessagesNotificationSound() })}>
                Take Over
              </Button>
            )}
            {isHydrated && !isInactive && isAiHandled && hasPermission(Permission.CONVERSATION_TAKEOVER) && (
              <Button size="sm" variant="secondary" onClick={() => takeover.mutate(undefined, { onSuccess: () => stopNewMessagesNotificationSound() })}>
                Take Over
              </Button>
            )}
            {isMine && !isAiHandled && !isInactive && (
              <Button size="sm" variant="secondary" onClick={() => returnToAi.mutate(undefined)}>
                Return to AI
              </Button>
            )}
            {isHydrated && !isInactive && hasPermission(Permission.CONVERSATION_TRANSFER) && (
              <Button size="sm" variant="secondary" title="Transfer" aria-label="Transfer" onClick={() => setTransferOpen(true)}>
                <ArrowRightLeft className="h-4 w-4" />
              </Button>
            )}
            <Link href={`/inbox/${conversationId}/ticket/new`} title="Buat Ticket">
              <Button size="sm" variant="secondary" aria-label="Buat Ticket">
                <Ticket className="h-4 w-4" />
              </Button>
            </Link>
            <Button size="sm" variant="secondary" title="Transkrip" aria-label="Transkrip" onClick={() => setTranscriptOpen(true)}>
              <FileText className="h-4 w-4" />
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setRightOpen((current) => !current)}
              title={rightOpen ? "Tutup panel info" : "Buka panel info"}
              aria-label={rightOpen ? "Tutup panel info" : "Buka panel info"}
            >
              {rightOpen ? <PanelRightClose className="h-4 w-4" /> : <PanelRightOpen className="h-4 w-4" />}
            </Button>
            {!isInactive ? (
              <Button
                size="sm"
                variant="danger"
                disabled={!canResolve || resolve.isPending}
                onClick={() => resolve.mutate(undefined)}
              >
                Resolve
              </Button>
            ) : isResolved ? (
              <Button size="sm" variant="secondary" onClick={() => reopen.mutate(undefined)}>
                Reopen
              </Button>
            ) : null}
          </div>
        </div>

        <div className="scrollbar-thin flex-1 space-y-3 overflow-y-auto p-4 sm:p-6" style={{
          backgroundColor: "#2e2e2e",
          backgroundImage: "url(/conversation-bg.png)",
        }}>
          {visibleMessages.map((m, index) => {
            const previousMessage = visibleMessages[index - 1];
            const startsNewDay = !previousMessage || getLocalDateKey(previousMessage.createdAt) !== getLocalDateKey(m.createdAt);

            return (
              <Fragment key={m.id}>
                {startsNewDay ? <MessageDateSeparator createdAt={m.createdAt} /> : null}
                <MessageBubble message={m} visitorName={visitorName} showSeen={m.id === lastSeenAgentMessageId} />
              </Fragment>
            );
          })}
          {(visitorTyping || aiTyping) && (
            <div className="text-xs text-zinc-500">
              {visitorTyping ? `${visitorName ?? "Visitor"} sedang mengetik…` : "AI sedang mengetik…"}
            </div>
          )}
          <div ref={messagesEndRef} />
        </div>

        <div className="border-t border-ink-600 p-4">
          {!canReply && <div className="mb-3 rounded-xl border border-amber-700/40 bg-amber-900/20 px-3 py-2 text-xs text-amber-200">{replyHint}</div>}
          <div className="mb-2 flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" onClick={() => suggestedReply.mutate()} disabled={!canReply || suggestedReply.isPending}>
              {suggestedReply.isPending ? "Menyusun..." : "Suggested Reply"}
            </Button>
            <span className="self-center text-xs text-zinc-500">Ketik <span className="font-mono text-gold-500">/shortcut</span> untuk memakai template.</span>
          </div>
          {shortcutQuery !== null && canReply ? (
            <div className="mb-2 rounded-xl border border-ink-600 bg-ink-800 p-2">
              {matchingTemplates.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {matchingTemplates.map((template) => (
                    <Button key={template.id} size="sm" variant="secondary" onClick={() => insertResponseTemplate(template)}>
                      <span className="font-mono text-gold-500">/{template.shortcut}</span>&nbsp;{template.title}
                    </Button>
                  ))}
                </div>
              ) : (
                <p className="px-1 py-0.5 text-xs text-zinc-500">Template dengan shortcut ini tidak ditemukan.</p>
              )}
            </div>
          ) : null}
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              ref={imageInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,application/pdf"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
                  toast.push("Format file harus PNG, JPEG, WEBP, atau PDF.", "error");
                  event.target.value = "";
                  return;
                }
                if (file.size > MAX_IMAGE_BYTES) {
                  toast.push("Ukuran file maksimal 10 MB.", "error");
                  event.target.value = "";
                  return;
                }
                setPendingImage({ file, previewUrl: URL.createObjectURL(file) });
                event.target.value = "";
              }}
            />

            <Textarea
              value={draft}
              onChange={(e) => handleDraftChange(e.target.value)}
              placeholder={pendingImage ? "Tambahkan pesan (opsional)..." : canReply ? "Tulis balasan..." : "Take over chat dulu sebelum membalas..."}
              className="min-h-[60px]"
              disabled={!canReply || uploadImage.isPending}
              onKeyDown={(e) => {
                if (!canReply) return;
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  if (draft.length > REPLY_MAX_LENGTH) return;
                  if (pendingImage) {
                    uploadImage.mutate({ file: pendingImage.file, content: draft.trim() });
                    return;
                  }
                  const exactTemplate = matchingTemplates.find((template) => template.shortcut.toLowerCase() === shortcutQuery);
                  if (exactTemplate) {
                    insertResponseTemplate(exactTemplate);
                    return;
                  }
                  if (draft.trim()) {
                    sendMessage.mutate({ content: draft, clientMessageId: crypto.randomUUID() });
                    setDraft("");
                    stopAgentTyping();
                  }
                }
              }}
            />

            <div className="flex flex-col items-center justify-between gap-1.5">
              <Button
                className="sm:self-end"
                disabled={!canReply || uploadImage.isPending || draft.length > REPLY_MAX_LENGTH || (!draft.trim() && !pendingImage)}
                onClick={() => {
                  if (!canReply || uploadImage.isPending || draft.length > REPLY_MAX_LENGTH) return;
                  if (pendingImage) {
                    uploadImage.mutate({ file: pendingImage.file, content: draft.trim() });
                    return;
                  }
                  if (!draft.trim()) return;
                  sendMessage.mutate({ content: draft, clientMessageId: crypto.randomUUID() });
                  setDraft("");
                  stopAgentTyping();
                }}
              >
                <Send />
              </Button>

              <Button variant="secondary" className="sm:self-end" disabled={!canReply || uploadImage.isPending || !!pendingImage} onClick={() => imageInputRef.current?.click()}>
                <ImagePlus />
              </Button>
            </div>
          </div>

          <div className="mt-1 flex items-center justify-between text-[11px]">
            {draft.length > REPLY_MAX_LENGTH ? (
              <span role="alert" className="text-red-400">Maksimal {REPLY_MAX_LENGTH} karakter.</span>
            ) : (
              <span />
            )}
            <span className={draft.length > REPLY_MAX_LENGTH ? "text-red-400" : draft.length >= REPLY_WARNING_LENGTH ? "text-yellow-400" : "text-zinc-500"}>
              {draft.length}/{REPLY_MAX_LENGTH}
            </span>
          </div>

          {pendingImage ? (
            <div className="mt-2 flex items-center justify-between gap-3 rounded-xl border border-ink-600 bg-ink-800 px-3 py-2 text-xs text-zinc-300">
              {pendingImage.file.type === "application/pdf" ? (
                <FileText className="h-8 w-8 shrink-0" />
              ) : (
                <img src={pendingImage.previewUrl} alt="" className="h-14 w-14 shrink-0 rounded-lg object-cover" />
              )}
              <span className="min-w-0 flex-1 truncate">{pendingImage.file.type === "application/pdf" ? `${pendingImage.file.name} akan dikirim bersama pesan` : "Gambar akan dikirim bersama pesan"}</span>
              <Button
                variant="ghost"
                className="h-8 w-8 px-0"
                aria-label="Hapus gambar"
                disabled={uploadImage.isPending}
                onClick={() => setPendingImage(null)}
              >
                <X />
              </Button>
            </div>
          ) : null}
          <div className="mt-2 flex flex-col gap-2 sm:flex-row">
            <Input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={canReply ? "Internal note (tidak terlihat customer)..." : "Take over chat dulu sebelum menambah catatan..."}
              disabled={!canReply}
            />
            <Button
              variant="secondary"
              className="sm:self-end"
              disabled={!canReply}
              onClick={() => {
                if (!canReply || !note.trim()) return;
                sendNote.mutate({ content: note });
                setNote("");
              }}
            >
              Catat
            </Button>
          </div>
        </div>
      </div>

      {rightOpen ? (
      <aside className="w-full overflow-y-auto border-t border-ink-600 bg-ink-800/40 p-4 xl:w-80 xl:shrink-0 xl:border-l xl:border-t-0">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-1">
          <section>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Customer</h3>
            <p className="mb-1 text-sm text-zinc-300">{customerDisplayName}</p>
            <p className="text-xs text-zinc-500">{conversation.customer?.email ?? conversation.leads?.[0]?.email ?? "-"}</p>
          </section>

          <section>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Halaman Sumber</h3>
            <p className="truncate text-xs text-zinc-500">{conversation.context?.pageUrl ?? "-"}</p>
          </section>

          <section>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Alasan Handoff</h3>
            <p className="text-xs text-zinc-400">{conversation.handoffReason ?? "-"}</p>
          </section>

          <section className="sm:col-span-2 xl:col-span-1">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Ringkasan AI</h3>
              <button className="text-[10px] text-gold-500 hover:underline" onClick={() => refreshSummary.mutate(undefined)}>
                Refresh
              </button>
            </div>
            {summary ? (
              <div className="space-y-2 text-xs text-zinc-400">
                <p>{summary.customerGoal}</p>
                {summary.openIssues.length > 0 && (
                  <ul className="list-disc pl-4">
                    {summary.openIssues.map((i, idx) => (
                      <li key={idx}>{i}</li>
                    ))}
                  </ul>
                )}
              </div>
            ) : (
              <p className="text-xs text-zinc-600">Belum ada ringkasan.</p>
            )}
          </section>

          <section>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">AI Runs Terakhir</h3>
            <div className="space-y-1 text-xs text-zinc-500">
              {recentAiRuns.map((run) => (
                <div key={run.id} className="flex justify-between gap-3">
                  <span className="truncate">{run.purpose}</span>
                  <span>{run.confidence != null ? `${Math.round(run.confidence * 100)}%` : "-"}</span>
                </div>
              ))}
            </div>
          </section>

          {conversation.ratingScore && (
            <section>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Rating Customer</h3>
              <p className="text-sm text-gold-500">{"*".repeat(conversation.ratingScore)}</p>
            </section>
          )}
        </div>
      </aside>
      ) : null}

      <TransferModal
        open={transferOpen}
        onClose={() => setTransferOpen(false)}
        onTransfer={(toAgentId) => transfer.mutate({ toAgentId })}
      />
      <Modal open={transcriptOpen} title="Transkrip Chat" onClose={() => setTranscriptOpen(false)} panelClassName="max-w-3xl">
        <div className="space-y-4">
          <p className="text-sm text-zinc-400">Transkrip mencakup pesan customer, AI, agent, sistem, dan catatan internal.</p>
          <Textarea readOnly value={transcript} rows={18} className="min-h-[360px] font-mono text-xs leading-6" />
          <div className="flex justify-end">
            <Button onClick={downloadTranscript} disabled={!transcript.trim()}>
              <Download className="mr-1.5 h-4 w-4" />
              Unduh .txt
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}

/** Per-availability dot + label colour for the transfer agent picker: Online green, Busy yellow, Offline red. */
const AVAILABILITY_META = {
  ONLINE: { label: "Online", dot: "bg-emerald-400", text: "text-emerald-400" },
  BUSY: { label: "Busy", dot: "bg-yellow-400", text: "text-yellow-400" },
  OFFLINE: { label: "Offline", dot: "bg-red-400", text: "text-red-400" },
} as const;

function availabilityMeta(availability: string) {
  return availability === "ONLINE" || availability === "BUSY" || availability === "OFFLINE"
    ? AVAILABILITY_META[availability]
    : AVAILABILITY_META.OFFLINE;
}

function TransferModal({ open, onClose, onTransfer }: { open: boolean; onClose: () => void; onTransfer: (agentId: string) => void }) {
  const queryClient = useQueryClient();
  const agentsQuery = useQuery({
    queryKey: ["agent", "transfer-candidates"],
    queryFn: () => apiClient.get<Array<{ userId: string; availability: string; activeChatCount: number; maxConcurrentChats: number; user: { name: string; email: string } }>>("/api/v1/agent/transfer-candidates"),
    enabled: open,
  });
  const [agentId, setAgentId] = useState("");

  // Start from a clean picker every time the dialog opens.
  useEffect(() => {
    if (open) setAgentId("");
  }, [open]);

  // Agents flip availability live (topbar toggle → `agent:status`). Refresh the candidate list on
  // every such event while the dialog is open, so a target that just went offline is greyed out
  // and the Transfer button blocks before the request is even sent.
  useEffect(() => {
    if (!open) return;
    const socket = getDashboardSocket();
    const refresh = () => queryClient.invalidateQueries({ queryKey: ["agent", "transfer-candidates"] });
    socket.on("agent:status", refresh);
    return () => {
      socket.off("agent:status", refresh);
    };
  }, [open, queryClient]);

  const selectedAgent = agentsQuery.data?.find((agent) => agent.userId === agentId);
  const selectedOffline = selectedAgent?.availability === "OFFLINE";

  return (
    <Modal open={open} title="Transfer ke Agent" onClose={onClose}>
      <Label>Pilih Agent</Label>
      <div role="listbox" aria-label="Pilih Agent" className="max-h-64 space-y-1 overflow-y-auto rounded-lg border border-ink-600 p-1">
        {agentsQuery.data?.length ? (
          agentsQuery.data.map((agent) => {
            const meta = availabilityMeta(agent.availability);
            const isOffline = agent.availability === "OFFLINE";
            const isSelected = agentId === agent.userId;
            return (
              <button
                key={agent.userId}
                type="button"
                role="option"
                aria-selected={isSelected}
                disabled={isOffline}
                onClick={() => setAgentId(agent.userId)}
                className={cn(
                  "flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors",
                  isSelected ? "bg-gold-500/10 ring-1 ring-gold-500/60" : "hover:bg-ink-700",
                  isOffline && "cursor-not-allowed opacity-50",
                )}
              >
                <span className="flex min-w-0 items-center gap-2">
                  {/* Status dot: green Online, yellow Busy, red Offline. */}
                  <span className={cn("h-2 w-2 shrink-0 rounded-full", meta.dot)} />
                  <span className="truncate text-zinc-200">{agent.user.name}</span>
                </span>
                <span className="flex shrink-0 items-center gap-2 text-xs">
                  <span className={meta.text}>{meta.label}</span>
                  <span className="text-zinc-500">
                    {agent.activeChatCount}/{agent.maxConcurrentChats}
                  </span>
                </span>
              </button>
            );
          })
        ) : (
          <p className="p-3 text-center text-xs text-zinc-600">Tidak ada agent tersedia.</p>
        )}
      </div>
      {selectedOffline ? (
        <p className="mt-2 text-xs text-red-400">Agent ini sedang offline dan tidak bisa menerima transfer.</p>
      ) : null}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Batal
        </Button>
        <Button
          disabled={!agentId || selectedOffline}
          onClick={() => {
            onTransfer(agentId);
            onClose();
          }}
        >
          Transfer
        </Button>
      </div>
    </Modal>
  );
}

