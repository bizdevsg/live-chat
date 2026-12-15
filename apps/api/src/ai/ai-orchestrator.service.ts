import { HttpStatus, Injectable } from "@nestjs/common";
import {
  asksForProfitGuarantee,
  extractCustomerServiceQuery,
  normalizeAccountNames,
  PROFIT_GUARANTEE_RETRIEVAL_HINT,
  stripConversationalFiller,
  stripLegacyAccountNames,
} from "@solidchat/ai-core";
import {
  DEFAULT_CONFIDENCE_THRESHOLD,
  ErrorCode,
  HandlerType,
  HandoffReason,
  HandoffSource,
  MessageType,
  SenderType,
  type ChatTurn,
  type KnowledgeSource,
} from "@solidchat/shared";
import { PrismaService } from "../prisma/prisma.service";
import { ConversationsService } from "../conversations/conversations.service";
import { RetrievalService } from "../knowledge/retrieval.service";
import { AiProviderFactory } from "./ai-provider.factory";
import { HandoffEvaluatorService } from "./handoff-evaluator.service";
import { promisesHandoff, resolveHandoffAction } from "./handoff-override";
import { SecurityEventService } from "../common/security/security-event.service";
import { RealtimeEmitterService } from "../realtime/realtime-emitter.service";
import { MarketDataService } from "../market-data/market-data.service";
import { ApiException } from "../common/errors/api.exception";
import { AiRunRecorderService } from "../common/ai-run-recorder.service";
import { messageContainsCredentials, withSensitiveDataNotice } from "./sensitive-data-notice";

/**
 * Detects a timed-out/unreachable OpenAI call by message shape rather than an `instanceof` check —
 * apps/api doesn't depend on the `openai` package directly (only @solidchat/ai-core does), so the
 * error crossing that boundary is a plain Error, not an SDK error class we could import here.
 */
function isTransientAiProviderError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /timed out|timeout|ECONNRESET|ETIMEDOUT|fetch failed/i.test(error.message);
}

const EMPTY_ANSWER_FALLBACK =
  "Maaf kak, saya belum bisa kasih jawaban untuk pertanyaan itu. Coba jelaskan lebih detail atau tekan Hubungi Agent biar dibantu petugas kami.";

/** Handoff confirmation shown to the customer; `topic` falls back to "hal ini" when unknown. */
export function handoffReplyText(topic?: string | null, options: { empathy?: boolean } = {}): string {
  const subject = topic?.trim() && topic.trim().length <= 60 && !/[\r\n]/.test(topic) ? topic.trim() : "hal ini";
  if (options.empathy) {
    return `Maaf ya kak, saya paham ${subject} ini bikin tidak nyaman. Saya hubungkan ke petugas kami supaya segera dibantu lebih lanjut. Mohon tunggu sebentar.`;
  }
  return `Baik kak, untuk ${subject} saya hubungkan ke petugas kami ya, supaya bisa dibantu lebih lanjut. Mohon tunggu sebentar.`;
}

/** Forced-handoff reasons where the customer has a problem or complaint, so the reply opens with empathy. */
const EMPATHY_HANDOFF_REASONS = new Set<string>([
  HandoffReason.DEPOSIT_ISSUE,
  HandoffReason.WITHDRAWAL_ISSUE,
  HandoffReason.TRANSACTION_DISPUTE,
  HandoffReason.SECURITY_RISK,
  HandoffReason.SUSPECTED_FRAUD,
  HandoffReason.ANGRY_CUSTOMER,
  HandoffReason.SERIOUS_COMPLAINT,
]);

/** Fixed topic wording for rule-based reasons; other reasons fall back to the classifier's retrieval query. */
const HANDOFF_REASON_TOPICS: Record<string, string> = {
  [HandoffReason.DEPOSIT_ISSUE]: "deposit",
  [HandoffReason.WITHDRAWAL_ISSUE]: "penarikan dana",
  [HandoffReason.TRANSACTION_DISPUTE]: "transaksi",
  [HandoffReason.SECURITY_RISK]: "keamanan akun",
};

const PROMPT_INJECTION_REFUSAL =
  "Maaf kak, saya tidak bisa menampilkan atau mengubah instruksi internal. Kalau ada pertanyaan seputar layanan SGB, saya siap bantu ya.";

/** Message used when the classifier picks a handoff action but leaves its reply blank. */
export function fallbackHandoffReply(action: string): string {
  switch (action) {
    case "OUT_OF_SCOPE":
      return "Maaf kak, saya hanya bisa bantu seputar layanan Solid Gold. Ada hal lain terkait layanan kami yang bisa saya bantu?";
    case "OFFER":
      return "Untuk hal ini perlu dibantu petugas kami. Mau saya hubungkan ke agent ya, kak?";
    case "TRANSFER":
      return handoffReplyText();
    default:
      return EMPTY_ANSWER_FALLBACK;
  }
}

const ACCOUNT_SCOPE_PATTERNS: Array<{ scope: string; pattern: RegExp }> = [
  // Old names (reguler/regular, prime) are still recognised: they map to the renamed accounts.
  { scope: "Akun Standard", pattern: /\b(?:akun|account)\s+(?:standard|standar|reguler|regular)\b|\b(?:standard|standar|reguler|regular)\s+account\b/i },
  { scope: "Akun Mini", pattern: /\b(?:akun|account)\s+(?:mini|prime)\b|\b(?:mini|prime)\s+account\b/i },
  { scope: "Akun Micro", pattern: /\b(?:akun|account)\s+micro\b|\bmicro\s+account\b/i },
];

function accountScopeOf(text: string): string | null {
  let best: { scope: string; index: number } | null = null;
  for (const { scope, pattern } of ACCOUNT_SCOPE_PATTERNS) {
    const global = new RegExp(pattern.source, "gi");
    for (const match of text.matchAll(global)) {
      if (!best || match.index! > best.index) best = { scope, index: match.index! };
    }
  }
  return best?.scope ?? null;
}

/**
 * The account type (Akun Micro, Akun Mini or Akun Standard) the customer has been talking about, when the
 * latest message doesn't name one itself. Without it, a standalone follow-up such as "1 lot minyak
 * berapa barel?" retrieves whichever account's spec chunk ranks highest and the AI answers with the
 * other account's numbers. Only the customer's own turns count, newest first, so an AI answer that
 * happened to mention the other account can't flip the scope.
 */
export function inferAccountScope(message: string, history: ChatTurn[]): string | null {
  if (accountScopeOf(message)) return null;
  const customerTurns = history.filter((turn) => turn.senderType === "VISITOR" || turn.senderType === "CUSTOMER");
  for (let i = customerTurns.length - 1; i >= 0; i -= 1) {
    const scope = accountScopeOf(customerTurns[i]?.content ?? "");
    if (scope) return scope;
  }
  return null;
}

/** Merges evidence lists in priority order, keeping the first occurrence of each chunk. */
export function mergeKnowledgeEvidence<T extends { chunkId: string }>(...lists: T[][]): T[] {
  const seen = new Set<string>();
  const merged: T[] = [];
  for (const list of lists) {
    for (const item of list) {
      if (seen.has(item.chunkId)) continue;
      seen.add(item.chunkId);
      merged.push(item);
    }
  }
  return merged;
}

/** A second retrieval query is only useful when the latest message depends on earlier turns. */
export function shouldUseContextualRetrieval(message: string, history: ChatTurn[]): boolean {
  if (history.length <= 1) return false;
  const normalized = message.trim().toLowerCase();
  if (!normalized || normalized.length > 140) return false;
  const hasContextReference = /\b(?:itu|tadi|tersebut|yang sama|kalau begitu|gimana dengan|bagaimana dengan|lanjut|that|those|earlier|how about)\b/i.test(normalized);
  const isShortAmbiguousQuestion = normalized.split(/\s+/).length <= 4 &&
    /^(?:berapa|gimana|bagaimana|kenapa|why|how)(?:\s|[?!.]|$)/i.test(normalized);
  return hasContextReference || isShortAmbiguousQuestion;
}

export function formatAnswerForCustomer(answer: string, sources: KnowledgeSource[], showSources: boolean, evidenceText: string[] = []): string {
  const allowedUrls = new Set(sources.map((source) => source.sourceUrl).filter((url): url is string => Boolean(url)));
  for (const content of evidenceText) {
    for (const url of content.match(/https?:\/\/[^\s<>"')\]]+/gi) ?? []) allowedUrls.add(url.replace(/[.,;!?]+$/, ""));
  }
  // Code-built and model-written text must never show the retired account names.
  const safeAnswer = stripLegacyAccountNames(answer)
    .replace(/\[([^\]]+)]\((https?:\/\/[^\s)]+)\)/gi, (_match, label: string, url: string) =>
      allowedUrls.has(url) ? `${label}: ${url}` : label,
    )
    .replace(/\bhttps?:\/\/[^\s<]+/gi, (rawUrl) => {
      const candidate = rawUrl.replace(/[),.;!?]+$/, "");
      const suffix = rawUrl.slice(candidate.length);
      return allowedUrls.has(candidate) ? `${candidate}${suffix}` : "";
    })
    .replace(/[ \t]+\n/g, "\n")
    .replace(/ {2,}/g, " ")
    .trim();

  if (!showSources || sources.length === 0) return safeAnswer;

  const seen = new Set<string>();
  const uniqueSources = sources.filter((source) => {
    const key = source.sourceUrl || source.documentId;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const list = uniqueSources
    .map((source) => `• ${source.title}${source.sourceUrl ? `: ${source.sourceUrl}` : ""}`)
    .join("\n");
  return `${safeAnswer}\n\nSumber:\n${list}`;
}

@Injectable()
export class AiOrchestratorService {
  /** Guards against double-answering when a visitor fires several messages in quick succession. */
  private readonly inFlightTurns = new Set<string>();
  private readonly pendingTurns = new Map<string, string[]>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly conversations: ConversationsService,
    private readonly retrieval: RetrievalService,
    private readonly aiProviderFactory: AiProviderFactory,
    private readonly handoffEvaluator: HandoffEvaluatorService,
    private readonly securityEvents: SecurityEventService,
    private readonly realtime: RealtimeEmitterService,
    private readonly marketData: MarketDataService,
    private readonly aiRuns: AiRunRecorderService,
  ) {}

  /**
   * Runs the full §16 pipeline for the visitor's latest message. Called right after
   * ConversationsService.postMessage. The AI responds immediately — there is no initial
   * delay; visitors who want a human use the "Hubungi Agent" button or are handed off
   * automatically when the AI cannot answer confidently.
   */
  async scheduleVisitorTurn(conversationId: string, messageId?: string): Promise<void> {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { status: true, handlerType: true },
    });
    if (!conversation || conversation.status === "CLOSED" || conversation.status === "RESOLVED" || conversation.handlerType !== HandlerType.AI) {
      return;
    }

    await this.processVisitorTurn(conversationId, messageId);
  }

  async processVisitorTurn(conversationId: string, messageId?: string): Promise<void> {
    // Serialize turns per conversation so a visitor firing several messages in quick
    // succession never triggers overlapping AI answers.
    if (messageId) {
      const pending = this.pendingTurns.get(conversationId) ?? [];
      if (!pending.includes(messageId)) pending.push(messageId);
      this.pendingTurns.set(conversationId, pending);
    }
    if (this.inFlightTurns.has(conversationId)) return;
    this.inFlightTurns.add(conversationId);
    try {
      if (!messageId) await this.runVisitorTurn(conversationId);
      const pending = this.pendingTurns.get(conversationId);
      while (pending?.length) await this.runVisitorTurn(conversationId, pending.shift());
    } finally {
      this.inFlightTurns.delete(conversationId);
      this.pendingTurns.delete(conversationId);
    }
  }

  async previewKnowledgeAnswer(organizationId: string, message: string) {
    const site = await this.prisma.site.findFirst({
      where: { organizationId },
      include: {
        organization: { select: { name: true } },
        settings: { select: { showAiSourcesToCustomer: true } },
      },
      orderBy: { createdAt: "asc" },
    });
    if (!site) {
      throw new ApiException(ErrorCode.SITE_NOT_FOUND, "Site tidak ditemukan untuk organization ini.");
    }

    const trimmedMessage = normalizeAccountNames(message.trim());
    const history: ChatTurn[] = [];
    try {
      const { provider, config, model } = await this.aiProviderFactory.getProviderForSite(site.id);
      const tracking = { organizationId, siteId: site.id, source: "KNOWLEDGE_TESTER" as const };
      const classifyStart = Date.now();
      const classification = await provider.classifyIntent({
        message: trimmedMessage,
        history,
        language: site.language,
      });
      await this.aiRuns.record({
        ...tracking,
        purpose: "CLASSIFY",
        provider: provider.name,
        model,
        latencyMs: Date.now() - classifyStart,
        confidence: classification.confidence,
        intent: classification.intent,
        ...provider.consumeTokenUsage?.(),
      });
      const forcedHandoffReason = this.handoffEvaluator.evaluate(trimmedMessage, classification);
      const retrievalQuery = classification.retrievalQuery?.trim() || extractCustomerServiceQuery(trimmedMessage, classification.intent);
      const [marketEvidence, knowledgeEvidence, answerPrompt] = await Promise.all([
        Promise.resolve(this.marketData.getRealtimePriceEvidence(trimmedMessage)),
        this.retrieval.retrieveForCustomer(site.id, retrievalQuery, { tracking }),
        this.prisma.aiPrompt.findFirst({
          where: {
            aiConfigurationId: config.id,
            purpose: "ANSWER",
            isActive: true,
          },
          orderBy: { version: "desc" },
        }),
      ]);
      const evidence = [...marketEvidence, ...knowledgeEvidence];
      const realtimePriceAnswer = this.marketData.getRealtimePriceAnswer(trimmedMessage);
      const answerStart = Date.now();
      const answer = forcedHandoffReason
        ? null
        : realtimePriceAnswer
          ? {
              answer: realtimePriceAnswer,
              confidence: 0.98,
              intent: classification.intent,
              handoffRequired: false,
              sources: marketEvidence.map((item) => ({
                documentId: item.documentId,
                chunkId: item.chunkId,
                title: item.title,
                version: item.version,
                score: 0.98,
              })),
            }
        : await provider.generateAnswer({
            message: trimmedMessage,
            history,
            language: site.language,
            intent: classification.intent,
            evidence,
            aiName: site.aiName,
            organizationName: site.organization.name,
            systemPrompt: answerPrompt?.content ?? null,
          });
      if (!forcedHandoffReason && !realtimePriceAnswer && answer) {
        await this.aiRuns.record({
          ...tracking,
          purpose: "ANSWER",
          provider: provider.name,
          model,
          latencyMs: Date.now() - answerStart,
          confidence: answer.confidence,
          intent: answer.intent,
          ...provider.consumeTokenUsage?.(),
        });
      }

      return {
        site: {
          id: site.id,
          name: site.name,
          aiName: site.aiName,
          language: site.language,
          organizationName: site.organization.name,
        },
        classification,
        retrievalQuery,
        forcedHandoffReason,
        evidence: evidence.map((item, index) => ({
          index: index + 1,
          sourceType: item.chunkId.startsWith("market-quote:") ? "MARKET" : "KNOWLEDGE",
          documentId: item.documentId,
          chunkId: item.chunkId,
          title: item.title,
          version: item.version,
          audience: item.audience,
          sourceUrl: item.sourceUrl,
          content: item.content,
        })),
        answer: answer
          ? {
              ...answer,
              formattedAnswer: formatAnswerForCustomer(
                answer.answer,
                answer.sources,
                site.settings?.showAiSourcesToCustomer ?? false,
                evidence.map((item) => item.content),
              ),
              lowConfidence: answer.confidence < DEFAULT_CONFIDENCE_THRESHOLD,
              // The answer generator's uncertainty flag is not a transfer decision. In production,
              // only the earlier structured handoff decision can move a conversation to an agent.
              wouldAutoHandoff: false,
            }
          : null,
      };
    } catch (error) {
      if (error instanceof ApiException) throw error;
      if (isTransientAiProviderError(error)) {
        throw new ApiException(
          ErrorCode.AI_PROVIDER_UNAVAILABLE,
          "AI provider (OpenAI) sedang lambat merespons atau timeout. Coba kirim pertanyaan yang sama lagi dalam beberapa detik.",
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }
      throw error;
    }
  }

  private async runVisitorTurn(conversationId: string, messageId?: string): Promise<void> {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: { customer: { select: { name: true } } },
    });
    if (!conversation || conversation.handlerType !== HandlerType.AI || conversation.status === "CLOSED" || conversation.status === "RESOLVED") return;

    const site = await this.prisma.site.findUnique({ where: { id: conversation.siteId }, include: { settings: true } });
    if (!site?.settings?.aiEnabled) return;

    const target = messageId ? await this.prisma.message.findUnique({ where: { id: messageId }, select: { createdAt: true } }) : null;
    if (messageId && !target) return;
    const messages = await this.prisma.message.findMany({
      where: { conversationId, deletedAt: null, isInternal: false, ...(target ? { createdAt: { lte: target.createdAt } } : {}) },
      orderBy: { createdAt: "desc" },
      take: 20,
    });
    const ordered = messages.reverse();
    if (messageId) {
      const targetIndex = ordered.findIndex((message) => message.id === messageId);
      if (targetIndex < 0) return;
      ordered.splice(targetIndex + 1);
    }
    const lastVisitorRaw = [...ordered].reverse().find((m) => m.senderType === SenderType.VISITOR || m.senderType === SenderType.CUSTOMER);
    if (!lastVisitorRaw) return;
    // Retired account names are rewritten for search and for the model only; the stored message
    // keeps the customer's original wording.
    const lastVisitorMessage = { ...lastVisitorRaw, content: normalizeAccountNames(lastVisitorRaw.content) };

    const history: ChatTurn[] = ordered.map((m) => ({
      senderType: m.senderType as ChatTurn["senderType"],
      content: normalizeAccountNames(m.content),
      createdAt: m.createdAt.toISOString(),
    }));

    // Drives the "AI sedang mengetik…" indicator in the widget/dashboard — reuses the same
    // typing:updated event agents use, just with from: "AI". Always cleared in `finally` so a
    // thrown/handed-off turn never leaves the indicator stuck on for the visitor.
    this.realtime.toConversation(conversationId, "typing:updated", { from: "AI", typing: true });
    let activeAiRunId: string | null = null;
    try {
      const { provider, config, model } = await this.aiProviderFactory.getProviderForSite(conversation.siteId);

      const classifyStart = Date.now();
      const classification = await provider.classifyIntent({
        message: lastVisitorMessage.content,
        history,
        language: conversation.language,
      });
      const classificationRun = await this.recordAiRun(conversationId, "CLASSIFY", provider.name, model, {
        latencyMs: Date.now() - classifyStart,
        confidence: classification.confidence,
        intent: classification.intent,
        ...provider.consumeTokenUsage?.(),
      });
      activeAiRunId = classificationRun.id;

      if (!conversation.intent) {
        await this.prisma.conversation.update({ where: { id: conversationId }, data: { intent: classification.intent, sentiment: classification.sentiment } });
      }

      if (classification.promptInjectionDetected) {
        await this.securityEvents.record({
          organizationId: conversation.organizationId,
          type: "PROMPT_INJECTION_DETECTED",
          severity: "MEDIUM",
          details: { conversationId },
        });
      }

      // Credentials pasted into the chat (password/PIN/OTP/card number): every reply below opens
      // with a reminder not to share them, whatever the model wrote.
      const storedFlag = (lastVisitorMessage.metadata as { containsCredentials?: boolean } | null)?.containsCredentials === true;
      const sharedSensitiveData = storedFlag || classification.containsSensitiveData || messageContainsCredentials(lastVisitorMessage.content);
      const customerReply = (text: string) => (sharedSensitiveData ? withSensitiveDataNotice(text) : text);

      // A prompt-injection attempt is refused politely and the AI keeps the conversation; it is
      // not a reason to hand off to an agent.
      if (classification.promptInjectionDetected) {
        await this.conversations.postMessage({
          conversationId,
          senderType: SenderType.AI,
          content: PROMPT_INJECTION_REFUSAL,
          messageType: MessageType.TEXT,
        });
        return;
      }

      const forcedReason = this.handoffEvaluator.evaluate(lastVisitorMessage.content, classification);
      if (forcedReason) {
        await this.markAiRunHandoff(classificationRun.id);
        await this.respondBeforeHandoff(conversationId, forcedReason, HandoffSource.SYSTEM_RULE, classification.retrievalQuery);
        return;
      }

      // Search the explicit latest question first. Embedding the whole recent transcript into one
      // query made a clear question such as "top up 2095000 jadi berapa" compete with unrelated
      // older turns and occasionally lose its rate/minimum evidence. Conversation context remains
      // useful for short follow-ups, but is supplementary evidence rather than the primary query.
      const baseRetrievalQuery = classification.retrievalQuery?.trim() || extractCustomerServiceQuery(lastVisitorMessage.content, classification.intent);
      // A "guaranteed profit / no loss?" question must also pull the legitimacy & scam-awareness
      // article, which shares no keywords with the question itself (UAT item 13).
      // Keep the account type the customer already set (e.g. "akun mini") on a follow-up that
      // doesn't repeat it, so Akun Reguler numbers don't outrank the Akun Mini ones.
      const accountScope = inferAccountScope(lastVisitorMessage.content, history);
      const scopedRetrievalQuery = accountScope ? `${baseRetrievalQuery}\n${accountScope}` : baseRetrievalQuery;
      const focusedRetrievalQuery = asksForProfitGuarantee(lastVisitorMessage.content)
        ? `${scopedRetrievalQuery}
${PROFIT_GUARANTEE_RETRIEVAL_HINT}`
        : scopedRetrievalQuery;
      const contextualRetrievalQuery = [...history.slice(-6).map((turn) => turn.content), focusedRetrievalQuery]
        .filter(Boolean)
        .join("\n");
      const useContextualRetrieval = shouldUseContextualRetrieval(lastVisitorMessage.content, history);
      // The classifier rewrites the question into `retrievalQuery` after reading the conversation, so
      // after an earlier topic (e.g. legality) it can drift away from what was just asked and the
      // legality hint above crowds out the real answer ("modal awal"). Always search with the
      // customer's own words too (minus leading filler like "oke makasih") and merge the results.
      const ownWordsQuery = stripConversationalFiller(lastVisitorMessage.content);
      const searchOwnWords = ownWordsQuery.length > 0 && ownWordsQuery !== baseRetrievalQuery.trim();
      const [marketEvidence, focusedKnowledgeEvidence, ownWordsKnowledgeEvidence, contextualKnowledgeEvidence] = await Promise.all([
        Promise.resolve(this.marketData.getRealtimePriceEvidence(lastVisitorMessage.content, history.map((turn) => turn.content).join("\n"))),
        this.retrieval.retrieveForCustomer(conversation.siteId, focusedRetrievalQuery, {
          tracking: {
            organizationId: conversation.organizationId,
            siteId: conversation.siteId,
            conversationId,
            source: "CHAT",
          },
        }),
        searchOwnWords
          ? this.retrieval.retrieveForCustomer(conversation.siteId, ownWordsQuery, {
              topK: 3,
              includeFullContext: false,
              tracking: {
                organizationId: conversation.organizationId,
                siteId: conversation.siteId,
                conversationId,
                source: "CHAT",
              },
            })
          : Promise.resolve([]),
        useContextualRetrieval
          ? this.retrieval.retrieveForCustomer(conversation.siteId, contextualRetrievalQuery, {
              topK: 3,
              includeFullContext: false,
              tracking: {
                organizationId: conversation.organizationId,
                siteId: conversation.siteId,
                conversationId,
                source: "CHAT",
              },
            })
          : Promise.resolve([]),
      ]);
      const knowledgeEvidence = mergeKnowledgeEvidence(
        focusedKnowledgeEvidence,
        ownWordsKnowledgeEvidence,
        contextualKnowledgeEvidence,
      );
      const evidence = [...marketEvidence, ...knowledgeEvidence];

      // Handoff decided by the classifier is checked against retrieval: the classifier never sees the
      // knowledge base, so with evidence available it only keeps a TRANSFER the visitor actually asked for.
      const handoffResolution = resolveHandoffAction({
        classifierAction: classification.handoffAction ?? "NONE",
        evidenceCount: evidence.length,
        message: lastVisitorMessage.content,
        history,
      });
      if (handoffResolution.finalAction !== "NONE") {
        // The classifier is told to write a reply for every non-NONE action but sometimes returns an
        // empty string, which used to be saved as a blank AI bubble. Fall back to a fixed message.
        await this.conversations.postMessage({
          conversationId,
          senderType: SenderType.AI,
          content: customerReply(classification.handoffReply?.trim() || fallbackHandoffReply(handoffResolution.finalAction)),
          messageType: MessageType.TEXT,
          metadata: { handoffDecision: handoffResolution },
        });
        if (handoffResolution.finalAction === "TRANSFER") {
          await this.markAiRunHandoff(classificationRun.id);
          await this.conversations.requestAgent(
            conversationId,
            HandoffReason.CUSTOMER_REQUESTED_HUMAN,
            HandoffSource.AI_DECISION,
          );
          await this.summarize(conversationId, "HANDOFF");
        }
        return;
      }

      const realtimePriceAnswer = this.marketData.getRealtimePriceAnswer(
        lastVisitorMessage.content,
        history.map((turn) => turn.content).join("\n"),
      );
      const answerPrompt = await this.prisma.aiPrompt.findFirst({
        where: {
          aiConfigurationId: config.id,
          purpose: "ANSWER",
          isActive: true,
        },
        orderBy: { version: "desc" },
      });

      const answerStart = Date.now();
      const answer = realtimePriceAnswer
        ? {
            answer: realtimePriceAnswer,
            confidence: 0.98,
            intent: classification.intent,
            handoffRequired: false,
            sources: marketEvidence.map((item) => ({
              documentId: item.documentId,
              chunkId: item.chunkId,
              title: item.title,
              version: item.version,
              score: 0.98,
            })),
          }
        : await provider.generateAnswer({
            message: lastVisitorMessage.content,
            history,
            language: conversation.language,
            intent: classification.intent,
            evidence,
            aiName: site.aiName,
            customerName: conversation.customer?.name,
            organizationName: "PT Solid Gold Berjangka",
            systemPrompt: answerPrompt?.content ?? null,
          });
      const aiRun = await this.recordAiRun(conversationId, "ANSWER", provider.name, model, {
        latencyMs: Date.now() - answerStart,
        confidence: answer.confidence,
        intent: answer.intent,
        // A regular answer must never create a queue handoff by itself. Human transfer has
        // already been decided above by the dedicated structured handoff decision (`TRANSFER`).
        // `generateAnswer` may still mark a reply as uncertain for wording/audit purposes, but
        // that is not consent from the customer and must not switch the handler to HUMAN.
        handoffRequired: false,
        ...provider.consumeTokenUsage?.(),
      });
      activeAiRunId = aiRun.id;

      const answerText = customerReply(
        formatAnswerForCustomer(answer.answer ?? "", answer.sources, site.settings.showAiSourcesToCustomer, evidence.map((item) => item.content)) || EMPTY_ANSWER_FALLBACK,
      );
      await this.conversations.postMessage({
        conversationId,
        senderType: SenderType.AI,
        content: answerText,
        messageType: MessageType.TEXT,
        aiRunId: aiRun.id,
        metadata: { confidence: answer.confidence, intent: answer.intent, sources: answer.sources, handoffDecision: handoffResolution },
      });

      // Safety net: the model sometimes writes "Saya akan menghubungkan kakak dengan petugas kami" in a
      // normal answer although no handoff was triggered above, leaving the customer waiting for nobody.
      // When the reply makes that promise, keep it by actually requesting an agent.
      if (promisesHandoff(answerText)) {
        await this.conversations
          .requestAgent(conversationId, HandoffReason.CUSTOMER_REQUESTED_HUMAN, HandoffSource.AI_DECISION)
          .then(() => this.summarize(conversationId, "HANDOFF"))
          .catch((handoffError) => console.error(`[AiOrchestratorService] promised handoff failed for conversation ${conversationId}:`, handoffError));
      }
    } catch (error) {
      // Every step above (classification, handoff decision, retrieval, the answer call itself)
      // can throw on a transient provider/DB hiccup. Both callers of scheduleVisitorTurn/
      // processVisitorTurn swallow rejections from this method (widget.controller.ts,
      // widget.gateway.ts) so that a failure never crashes the request — but that also meant a
      // thrown error here left the visitor with dead air: typing indicator off, no reply, no
      // handoff. Always give the visitor something and route them to a human instead.
      console.error(`[AiOrchestratorService] visitor turn failed for conversation ${conversationId}:`, error);
      if (activeAiRunId) {
        await this.markAiRunHandoff(activeAiRunId, error).catch((recordError) =>
          console.error(`[AiOrchestratorService] failed to mark AI run ${activeAiRunId} as handoff:`, recordError),
        );
      }
      await this.respondBeforeHandoff(conversationId, HandoffReason.AI_FAILED_TWICE, HandoffSource.AI_ERROR_FALLBACK).catch((handoffError) =>
        console.error(`[AiOrchestratorService] fallback handoff also failed for conversation ${conversationId}:`, handoffError),
      );
    } finally {
      this.realtime.toConversation(conversationId, "typing:updated", { from: "AI", typing: false });
    }
  }

  private async respondBeforeHandoff(conversationId: string, reason: HandoffReason, source: HandoffSource, topic?: string | null) {
    const content = handoffReplyText(HANDOFF_REASON_TOPICS[reason] ?? topic, { empathy: EMPATHY_HANDOFF_REASONS.has(reason) });
    // Don't repeat the identical handoff text when the previous AI turn already said it
    // (e.g. no agent online, so the AI kept the conversation and the visitor sent another message).
    const lastAiMessage = await this.prisma.message.findFirst({
      where: { conversationId, deletedAt: null, senderType: SenderType.AI },
      orderBy: { createdAt: "desc" },
      select: { content: true },
    });
    if (lastAiMessage?.content !== content) {
      await this.conversations.postMessage({
        conversationId,
        senderType: SenderType.AI,
        content,
        messageType: MessageType.TEXT,
      });
    }
    await this.conversations.requestAgent(conversationId, reason, source);
    await this.summarize(conversationId, "HANDOFF");
  }

  async summarize(conversationId: string, trigger: "HANDOFF" | "RESOLVED" | "LENGTH" | "MANUAL") {
    const conversation = await this.prisma.conversation.findUnique({ where: { id: conversationId } });
    if (!conversation) return null;

    const messages = await this.prisma.message.findMany({ where: { conversationId, deletedAt: null }, orderBy: { createdAt: "asc" } });
    const history: ChatTurn[] = messages.map((m) => ({
      senderType: m.senderType as ChatTurn["senderType"],
      content: m.content,
      createdAt: m.createdAt.toISOString(),
    }));

    const { provider, model } = await this.aiProviderFactory.getProviderForSite(conversation.siteId);
    const start = Date.now();
    const summary = await provider.summarizeConversation({ history, language: conversation.language });
    await this.recordAiRun(conversationId, "SUMMARY", provider.name, model, {
      latencyMs: Date.now() - start,
      ...provider.consumeTokenUsage?.(),
    });

    return this.prisma.conversationSummary.create({
      data: {
        conversationId,
        customerGoal: summary.customerGoal,
        importantFacts: summary.importantFacts,
        actionsTaken: summary.actionsTaken,
        openIssues: summary.openIssues,
        sensitiveDataDetected: summary.sensitiveDataDetected,
        trigger,
      },
    });
  }

  async generateSuggestedReplyForAgent(conversationId: string, agentId: string) {
    const conversation = await this.prisma.conversation.findUnique({ where: { id: conversationId } });
    if (!conversation) return null;

    const messages = await this.prisma.message.findMany({ where: { conversationId, deletedAt: null }, orderBy: { createdAt: "asc" } });
    const history: ChatTurn[] = messages.map((m) => ({
      senderType: m.senderType as ChatTurn["senderType"],
      content: normalizeAccountNames(m.content),
      createdAt: m.createdAt.toISOString(),
    }));
    const lastVisitorMessage = [...messages].reverse().find((m) => m.senderType === SenderType.VISITOR || m.senderType === SenderType.CUSTOMER);

    const { provider, config, model } = await this.aiProviderFactory.getProviderForSite(conversation.siteId);
    const [evidence, answerPrompt, site, agent] = await Promise.all([
      lastVisitorMessage
        ? this.retrieval.retrieveForAgent(conversation.siteId, normalizeAccountNames(lastVisitorMessage.content), {
            organizationId: conversation.organizationId,
            siteId: conversation.siteId,
            conversationId,
            source: "CHAT",
          })
        : Promise.resolve([]),
      this.prisma.aiPrompt.findFirst({
        where: { aiConfigurationId: config.id, purpose: "ANSWER", isActive: true },
        orderBy: { version: "desc" },
      }),
      this.prisma.site.findUnique({ where: { id: conversation.siteId }, select: { aiName: true } }),
      this.prisma.user.findUnique({ where: { id: agentId }, select: { name: true } }),
    ]);

    const start = Date.now();
    const result = await provider.generateSuggestedReply({
      history,
      language: conversation.language,
      evidence,
      aiName: site?.aiName ?? "Asisten Virtual",
      agentName: agent?.name?.trim() || "Tim Customer Service",
      organizationName: "PT Solid Gold Berjangka",
      systemPrompt: answerPrompt?.content ?? null,
    });
    const aiRun = await this.recordAiRun(conversationId, "SUGGESTED_REPLY", provider.name, model, {
      latencyMs: Date.now() - start,
      confidence: result.confidence,
      ...provider.consumeTokenUsage?.(),
    });

    return { aiRunId: aiRun.id, reply: result.reply, sources: result.sources, confidence: result.confidence };
  }

  async submitFeedback(aiRunId: string, agentId: string, helpful: boolean, used: boolean, edited: boolean) {
    return this.prisma.aiFeedback.create({ data: { aiRunId, agentId, helpful, used, edited } });
  }

  private async markAiRunHandoff(aiRunId: string, error?: unknown) {
    return this.prisma.aiRun.update({
      where: { id: aiRunId },
      data: {
        handoffRequired: true,
        ...(error
          ? {
              status: "ERROR",
              errorMessage: error instanceof Error ? error.message : String(error),
            }
          : {}),
      },
    });
  }

  private async recordAiRun(
    conversationId: string,
    purpose: "CLASSIFY" | "ANSWER" | "SUMMARY" | "SUGGESTED_REPLY" | "EMBEDDING",
    provider: string,
    model: string,
    extra: { inputTokens?: number; outputTokens?: number; latencyMs?: number; confidence?: number; intent?: string; handoffRequired?: boolean; status?: "SUCCESS" | "ERROR" | "TIMEOUT" },
  ) {
    const conversation = await this.prisma.conversation.findUniqueOrThrow({
      where: { id: conversationId },
      select: { organizationId: true, siteId: true },
    });
    return this.aiRuns.record({
      organizationId: conversation.organizationId,
      siteId: conversation.siteId,
      conversationId,
      source: "CHAT",
      purpose,
      provider,
      model,
      ...extra,
    });
  }
}
