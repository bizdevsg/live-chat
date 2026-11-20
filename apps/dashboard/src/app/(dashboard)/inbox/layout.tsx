"use client";

import { type ReactNode, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, LoaderCircle, PanelLeftClose, PanelLeftOpen, Search, X } from "lucide-react";
import { apiClient } from "@/lib/api-client";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useConversationRealtimeStore } from "@/lib/conversation-realtime-store";
import { getDashboardSocket } from "@/lib/socket";
import type { ConversationSummary } from "@/lib/types";
import { useAuthStore } from "@/lib/auth-store";
import { isSuperAdminRole } from "@/lib/is-super-admin";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import { useToast } from "@/components/ui/toast";
import { AutoReturnCountdown } from "@/components/inbox/auto-return-countdown";

type Tab = "waiting" | "mine" | "closed" | "all";

interface ConversationBackup {
  schemaVersion: number;
  exportedAt: string;
  organizationId: string;
  exportedByUserId: string;
  conversationCount: number;
  attachmentsEmbedded: boolean;
  conversations: unknown[];
}

/** A visitor asked for a human (or the AI handed off) and no agent has picked it up yet. */
const WAITING_FOR_AGENT = new Set(["QUEUED", "WAITING_AGENT"]);
const ONGOING_STATUSES = new Set(["AI_ACTIVE", "QUEUED", "WAITING_AGENT", "AGENT_ACTIVE"]);

function getWaitingRank(status: string) {
  if (WAITING_FOR_AGENT.has(status)) return 0;
  if (status === "AI_ACTIVE") return 1;
  if (status === "RESOLVED" || status === "CLOSED") return 2;
  return 3;
}

const STATUS_META: Record<string, { label: string; tone: "green" | "amber" | "gold" | "blue" | "red" }> = {
  QUEUED: { label: "Sedang Menunggu Agent", tone: "amber" },
  WAITING_AGENT: { label: "Sedang Menunggu Agent", tone: "amber" },
  AGENT_ACTIVE: { label: "Ditangani Agent", tone: "green" },
  AI_ACTIVE: { label: "AI Aktif", tone: "blue" },
  RESOLVED: { label: "Selesai", tone: "green" },
  CLOSED: { label: "Ditutup", tone: "red" },
};

function StatusBadge({ status, assignedAgentId, handlerType }: { status: string; assignedAgentId?: string | null; handlerType?: string | null }) {
  if (status === "RESOLVED") {
    const resolvedLabel = assignedAgentId ? "Selesai Agent" : handlerType === "AI" ? "Selesai AI" : "Selesai";
    return <Badge tone="green">{resolvedLabel}</Badge>;
  }

  const meta = STATUS_META[status] ?? { label: status, tone: "gold" as const };
  return <Badge tone={meta.tone}>{meta.label}</Badge>;
}

function ConversationNotificationBadge({ show }: { show: boolean }) {
  if (!show) return null;
  return (
    <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white">
      Baru
    </span>
  );
}

export default function InboxLayout({ children }: { children: ReactNode }) {
  const params = useParams<{ conversationId?: string }>();
  const [tab, setTab] = useState<Tab>("waiting");
  const [isBackingUp, setIsBackingUp] = useState(false);
  const [leftOpen, setLeftOpen] = useState(true);
  // SC-049: search by customer name / email / phone / message text, debounced 300 ms.
  const [searchInput, setSearchInput] = useState("");
  const searchTerm = useDebouncedValue(searchInput.trim(), 300);
  const searchQs = searchTerm ? `?q=${encodeURIComponent(searchTerm)}` : "";
  const queryClient = useQueryClient();
  const toast = useToast();
  const user = useAuthStore((state) => state.user);
  const isSuperAdmin = isSuperAdminRole(user?.roles);
  const unreadByConversationId = useConversationRealtimeStore((s) => s.unreadByConversationId);
  const activeConversationId = useConversationRealtimeStore((s) => s.activeConversationId);

  // Socket `queue:updated` is the fast path; this poll is the fallback for when the realtime
  // connection is down (e.g. a dropped tunnel). refetchIntervalInBackground keeps it running
  // when the agent has the inbox open in an unfocused tab.
  const waitingQuery = useQuery({
    queryKey: ["agent", "queue", searchTerm],
    queryFn: () => apiClient.get<ConversationSummary[]>(`/api/v1/agent/queue${searchQs}`),
    placeholderData: keepPreviousData,
    refetchInterval: 15000,
    refetchIntervalInBackground: true,
  });

  const mineQuery = useQuery({
    queryKey: ["agent", "conversations", "mine", searchTerm],
    queryFn: () => apiClient.get<ConversationSummary[]>(`/api/v1/agent/conversations${searchQs}`),
    placeholderData: keepPreviousData,
    refetchInterval: 15000,
    refetchIntervalInBackground: true,
    enabled: !isSuperAdmin,
  });

  const closedQuery = useQuery({
    queryKey: ["agent", "conversations", "closed-without-agent-reply", searchTerm],
    queryFn: () => apiClient.get<ConversationSummary[]>(`/api/v1/agent/closed${searchQs}`),
    placeholderData: keepPreviousData,
    refetchInterval: 15000,
    refetchIntervalInBackground: true,
    enabled: !isSuperAdmin,
  });

  const allQuery = useQuery({
    queryKey: ["agent", "conversations", "all", searchTerm],
    queryFn: () => apiClient.get<ConversationSummary[]>(`/api/v1/agent/conversations/all${searchQs}`),
    placeholderData: keepPreviousData,
    refetchInterval: 15000,
    refetchIntervalInBackground: true,
    enabled: isSuperAdmin,
  });

  useEffect(() => {
    const socket = getDashboardSocket();
    const invalidate = () => {
      queryClient.invalidateQueries({ queryKey: ["agent", "queue"] });
      queryClient.invalidateQueries({ queryKey: ["agent", "conversations"] });
    };
    socket.on("queue:updated", invalidate);
    socket.on("message:created", invalidate);
    socket.on("message:updated", invalidate);
    socket.on("conversation:assigned", invalidate);
    socket.on("conversation:updated", invalidate);
    socket.on("notification:new", invalidate);
    return () => {
      socket.off("queue:updated", invalidate);
      socket.off("message:created", invalidate);
      socket.off("message:updated", invalidate);
      socket.off("conversation:assigned", invalidate);
      socket.off("conversation:updated", invalidate);
      socket.off("notification:new", invalidate);
    };
  }, [queryClient]);

  const rawList =
    tab === "waiting"
      ? (waitingQuery.data ?? [])
      : tab === "mine"
        ? (mineQuery.data ?? [])
        : tab === "closed"
          ? (closedQuery.data ?? [])
          : (allQuery.data ?? []);
  // In the Waiting tab, float conversations that need a human to the top (server order —
  // lastMessageAt desc — is preserved within each group since Array.sort is stable).
  const list =
    tab === "waiting"
      ? [...rawList].sort(
          (a, b) => getWaitingRank(a.status) - getWaitingRank(b.status),
        )
      : rawList;
  const tabCounts = {
    waiting: waitingQuery.data?.filter((conversation) => ONGOING_STATUSES.has(conversation.status)).length ?? 0,
    mine: mineQuery.data?.length ?? 0,
    closed: closedQuery.data?.length ?? 0,
    all: allQuery.data?.length ?? 0,
  };
  const tabs: Tab[] = isSuperAdmin ? ["waiting", "all"] : ["waiting", "mine", "closed"];

  async function downloadConversationBackup() {
    if (isBackingUp) return;
    setIsBackingUp(true);

    try {
      const backup = await apiClient.get<ConversationBackup>("/api/v1/agent/conversations/backup");
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json;charset=utf-8" });
      const downloadUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      const timestamp = backup.exportedAt.replace(/[:.]/g, "-");
      link.href = downloadUrl;
      link.download = `solidchat-conversations-${timestamp}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(downloadUrl);
      toast.push(`${backup.conversationCount} conversation berhasil dibackup.`, "success");
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Backup conversation gagal diunduh.", "error");
    } finally {
      setIsBackingUp(false);
    }
  }

  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden md:flex-row">
      <div
        className={cn(
          "flex w-full min-w-0 flex-col border-b border-ink-600 bg-ink-800/40 transition-[width] md:border-b-0 md:border-r",
          leftOpen
            ? "max-h-[42vh] min-h-[240px] md:max-h-none md:min-h-0 md:w-72 md:shrink-0"
            : "max-h-11 md:max-h-none md:w-11 md:shrink-0",
        )}
      >
        <div className={cn("flex items-center border-b border-ink-600", leftOpen ? "justify-between px-3 py-1.5" : "justify-center py-1.5")}>
          {leftOpen ? <span className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">Percakapan</span> : null}
          <button
            type="button"
            onClick={() => setLeftOpen((current) => !current)}
            aria-label={leftOpen ? "Tutup daftar chat" : "Buka daftar chat"}
            className="rounded-md p-1.5 text-zinc-500 transition-colors hover:bg-ink-700 hover:text-zinc-200"
          >
            {leftOpen ? <PanelLeftClose className="h-4 w-4" aria-hidden="true" /> : <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />}
          </button>
        </div>
        {!leftOpen ? null : (
          <>
        {isSuperAdmin ? (
          <div className="border-b border-ink-600 p-3">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="w-full"
              onClick={downloadConversationBackup}
              disabled={isBackingUp}
            >
              {isBackingUp ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Download className="h-4 w-4" aria-hidden="true" />}
              {isBackingUp ? "Menyiapkan backup..." : "Backup percakapan (JSON)"}
            </Button>
          </div>
        ) : null}
        <div className="border-b border-ink-600 p-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" aria-hidden="true" />
            <input
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              maxLength={100}
              placeholder="Cari nama, email, telepon, atau pesan"
              aria-label="Cari percakapan"
              className="h-9 w-full rounded-lg border border-ink-600 bg-ink-900 pl-8 pr-8 text-sm text-zinc-200 outline-none placeholder:text-zinc-600 focus:border-gold-500"
            />
            {searchInput ? (
              <button
                type="button"
                onClick={() => setSearchInput("")}
                aria-label="Hapus pencarian"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-zinc-500 hover:text-zinc-200"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>
        <div className="flex border-b border-ink-600 text-xs">
          {tabs.map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={cn("flex-1 py-3 font-medium uppercase tracking-wide", tab === t ? "border-b-2 border-gold-500 text-gold-500" : "text-zinc-500")}
            >
              <span className="inline-flex items-center gap-2">
                <span>{t === "waiting" ? "Waiting" : t === "all" ? "All Chats" : t === "mine" ? "My Chats" : "Closed"}</span>
                <span className={cn("rounded-full px-1.5 py-0.5 text-[10px] leading-none", tab === t ? "bg-gold-500/20 text-gold-500" : "bg-zinc-800 text-zinc-400")}>
                  {tabCounts[t]}
                </span>
              </span>
            </button>
          ))}
        </div>
        <div className="scrollbar-thin flex-1 overflow-y-auto">
          {list.length === 0 && (
            <p className="p-4 text-center text-xs text-zinc-600">
              {searchTerm ? `Tidak ada percakapan yang cocok dengan "${searchTerm}".` : "Tidak ada conversation."}
            </p>
          )}
          {list.map((c) => (
            (() => {
              const customerName = c.customer?.name ?? c.leads?.[0]?.name ?? c.context?.pageTitle ?? "Visitor anonim";
              const subtitle = c.intent ?? c.context?.pageTitle ?? "Belum diklasifikasi";
              const latestMessage = c.messages?.[0];
              const hasUnreadFromServer =
                !!latestMessage &&
                ["VISITOR", "CUSTOMER"].includes(latestMessage.senderType) &&
                (latestMessage.receipts?.length ?? 0) === 0;
              const hasUnreadFromSession = !!unreadByConversationId[c.id] && activeConversationId !== c.id;
              const hasUnreadCustomerMessage = hasUnreadFromServer || hasUnreadFromSession;
              return (
                <Link
                  key={c.id}
                  href={`/inbox/${c.id}`}
                  className={cn(
                    "block border-b border-ink-700 px-4 py-3 hover:bg-ink-700",
                    params?.conversationId === c.id && "bg-ink-700",
                  )}
                >
                  <div className="mb-1 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium text-zinc-200">{customerName}</div>
                      <div className="truncate text-xs text-zinc-500">{subtitle}</div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <ConversationNotificationBadge show={hasUnreadCustomerMessage} />
                      <StatusBadge status={c.status} assignedAgentId={c.assignedAgentId} handlerType={c.handlerType} />
                    </div>
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-zinc-600">
                    <span className="truncate">{c.lastMessageAt ? new Date(c.lastMessageAt).toLocaleString("id-ID") : "-"}</span>
                    <AutoReturnCountdown deadlineAt={c.agentReplyDeadlineAt} compact />
                  </div>
                </Link>
              );
            })()
          ))}
        </div>
          </>
        )}
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col xl:flex-row">{children}</div>
    </div>
  );
}
