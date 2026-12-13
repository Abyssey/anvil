import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { applyMentionCompletion, extractMentionedPaths, getActiveMention } from "../mentionParser";
import {
  applySlashCompletion,
  buildSlashCommandList,
  filterSlashCommands,
  getCompletedLeadingSlashNames,
  getSlashQuery,
  type ParsedSlashCommand,
  type SlashCommandItem,
} from "../slashCommands";
import type {
  MentionCandidate,
  MessageAttachment,
  PendingAttachment,
  SendMessageExtras,
} from "../types";

const EMPTY_MENTIONS: MentionCandidate[] = [];

interface UseComposerMenusParams {
  composerRef: RefObject<HTMLElement | null>;
  composerDraft: string;
  availableSkills: readonly { name: string; description: string }[];
  isStreaming: boolean;
  hasPendingInterrupt: boolean;
  readyAttachments: readonly PendingAttachment[];
  hasUploadingAttachment: boolean;
  onSetDraft: (next: string) => void;
  onSetError: (msg: string | null) => void;
  onArmPlan: () => void;
  onClearAttachments: () => void;
  onSubmitDraft: (draft: string) => void;
  onSendMessage: (
    content: string,
    explicitPinnedSkills?: string[],
    options?: SendMessageExtras,
  ) => Promise<void>;
  onCompactSession?: (focus?: string) => Promise<void>;
  onAskBtw?: (question: string, mentionedPaths?: string[]) => Promise<void>;
  onForkSession?: (title?: string) => Promise<void>;
  onStartReview?: (focus?: string) => Promise<void>;
  onSearchMentionPaths?: (query: string, signal?: AbortSignal) => Promise<MentionCandidate[]>;
}

export function useComposerMenus({
  composerRef,
  composerDraft,
  availableSkills,
  isStreaming,
  hasPendingInterrupt,
  readyAttachments,
  hasUploadingAttachment,
  onSetDraft,
  onSetError,
  onArmPlan,
  onClearAttachments,
  onSubmitDraft,
  onSendMessage,
  onCompactSession,
  onAskBtw,
  onForkSession,
  onStartReview,
  onSearchMentionPaths,
}: UseComposerMenusParams) {
  const readyAttachmentCount = readyAttachments.length;
  const [dismissedSlashDraft, setDismissedSlashDraft] = useState<string | null>(null);
  const [slashActiveIdx, setSlashActiveIdx] = useState(0);
  const [dismissedMentionDraft, setDismissedMentionDraft] = useState<string | null>(null);
  const [mentionActiveIdx, setMentionActiveIdx] = useState(0);
  const [mentionItems, setMentionItems] = useState<MentionCandidate[]>(EMPTY_MENTIONS);
  const [isMentionLoading, setIsMentionLoading] = useState(false);

  const slashItems = useMemo(() => buildSlashCommandList(availableSkills), [availableSkills]);
  const slashQuery = !isStreaming && !hasPendingInterrupt ? getSlashQuery(composerDraft) : null;
  const completedSlashNames = useMemo(
    () => getCompletedLeadingSlashNames(composerDraft),
    [composerDraft],
  );
  const filteredSlash = useMemo(
    () => filterSlashCommands(slashItems, slashQuery, completedSlashNames),
    [slashItems, slashQuery, completedSlashNames],
  );
  const isSlashMenuOpen =
    slashQuery !== null && filteredSlash.length > 0 && dismissedSlashDraft !== composerDraft;
  const safeSlashIdx = Math.min(slashActiveIdx, Math.max(0, filteredSlash.length - 1));

  const activeMention =
    !isSlashMenuOpen && !isStreaming && !hasPendingInterrupt && onSearchMentionPaths
      ? getActiveMention(composerDraft)
      : null;
  const mentionQuery = activeMention?.query ?? null;
  const isMentionMenuOpen =
    activeMention !== null &&
    dismissedMentionDraft !== composerDraft &&
    (isMentionLoading || mentionItems.length > 0 || activeMention.query.length > 0);
  const safeMentionIdx = Math.min(mentionActiveIdx, Math.max(0, mentionItems.length - 1));

  useEffect(() => {
    if (mentionQuery === null || !onSearchMentionPaths || dismissedMentionDraft === composerDraft) {
      setMentionItems((prev) => (prev.length === 0 ? prev : EMPTY_MENTIONS));
      setIsMentionLoading((prev) => (prev ? false : prev));
      return;
    }
    const ctrl = new AbortController();
    setIsMentionLoading(true);
    const timer = window.setTimeout(() => {
      onSearchMentionPaths(mentionQuery, ctrl.signal)
        .then((res) => {
          if (!ctrl.signal.aborted) {
            setMentionItems(res.length === 0 ? EMPTY_MENTIONS : res);
            setMentionActiveIdx(0);
          }
        })
        .catch(() => {
          if (!ctrl.signal.aborted) {
            setMentionItems((prev) => (prev.length === 0 ? prev : EMPTY_MENTIONS));
          }
        })
        .finally(() => {
          if (!ctrl.signal.aborted) setIsMentionLoading(false);
        });
    }, 90);
    return () => {
      ctrl.abort();
      window.clearTimeout(timer);
    };
  }, [mentionQuery, composerDraft, dismissedMentionDraft, onSearchMentionPaths]);

  const dispatchSlashCommand = (cmd: ParsedSlashCommand) => {
    if (cmd.kind === "btw") {
      if (!cmd.question) return onSetError("Enter a side question (e.g. /btw what side effects does this have?)");
      onSetDraft("");
      onSetError(null);
      void onAskBtw?.(cmd.question, extractMentionedPaths(cmd.question));
      return;
    }
    if (cmd.kind === "fork") {
      onSetDraft("");
      onSetError(null);
      void onForkSession?.(cmd.title || undefined);
      return;
    }
    if (cmd.kind === "review") {
      if (isStreaming) return onSetError("Wait for the active run to finish before running /review.");
      onSetDraft("");
      onSetError(null);
      void onStartReview?.(cmd.focus || undefined);
      return;
    }
    if (cmd.kind === "compact") {
      onSetDraft("");
      onSetError(null);
      if (!onCompactSession) return;
      if (isStreaming) return onSetError("Wait for the active run to finish before running /compact.");
      void onCompactSession(cmd.focus || undefined);
      return;
    }
    onSetDraft("");
    onSetError(null);
    if (!cmd.prompt) return onArmPlan();
    if (hasUploadingAttachment) return onSetError("Wait for attachments to finish uploading.");
    const uploadedList = readyAttachments
      .map((a) => a.uploaded)
      .filter((a): a is MessageAttachment => Boolean(a));
    const mentionedPaths = extractMentionedPaths(cmd.prompt);
    onClearAttachments();
    void onSendMessage(cmd.prompt, undefined, {
      explicitMode: "plan",
      ...(uploadedList.length > 0 ? { attachments: uploadedList } : {}),
      ...(mentionedPaths.length > 0 ? { mentionedPaths } : {}),
    });
  };

  const handleSelectSlashItem = (item: SlashCommandItem, action: "complete" | "execute") => {
    setDismissedSlashDraft(null);
    setSlashActiveIdx(0);
    if (action === "execute") {
      if (item.kind === "command" && completedSlashNames.size === 0) {
        if (item.name === "btw") {
          onSetDraft(applySlashCompletion(composerDraft, item.command));
          return;
        }
        if (item.name === "compact") return dispatchSlashCommand({ kind: "compact", focus: "" });
        if (item.name === "plan") return dispatchSlashCommand({ kind: "plan", prompt: "" });
        if (item.name === "fork") return dispatchSlashCommand({ kind: "fork", title: "" });
        if (item.name === "review") return dispatchSlashCommand({ kind: "review", focus: "" });
      }
      const lastToken = composerDraft.split(/\s+/).at(-1) ?? "";
      if (lastToken.toLowerCase() === item.command.toLowerCase()) {
        onSubmitDraft(composerDraft);
        return;
      }
    }
    onSetDraft(applySlashCompletion(composerDraft, item.command));
  };

  const handleSelectMentionItem = (item: MentionCandidate) => {
    setDismissedMentionDraft(null);
    setMentionActiveIdx(0);
    onSetDraft(applyMentionCompletion(composerDraft, item.path));
  };

  const keyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyHandlerRef.current = (e: KeyboardEvent) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (isSlashMenuOpen) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        setSlashActiveIdx((idx) => (idx + 1) % filteredSlash.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        setSlashActiveIdx((idx) => (idx - 1 + filteredSlash.length) % filteredSlash.length);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setDismissedSlashDraft(composerDraft);
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        e.stopPropagation();
        handleSelectSlashItem(filteredSlash[safeSlashIdx], "complete");
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        handleSelectSlashItem(filteredSlash[safeSlashIdx], "execute");
        return;
      }
    }
    if (isMentionMenuOpen && mentionItems.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        setMentionActiveIdx((idx) => (idx + 1) % mentionItems.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        setMentionActiveIdx((idx) => (idx - 1 + mentionItems.length) % mentionItems.length);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setDismissedMentionDraft(composerDraft);
        return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        e.stopPropagation();
        handleSelectMentionItem(mentionItems[safeMentionIdx]);
        return;
      }
    }
    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      !composerDraft.trim() &&
      readyAttachmentCount > 0 &&
      !isStreaming &&
      !hasPendingInterrupt
    ) {
      e.preventDefault();
      e.stopPropagation();
      onSubmitDraft(composerDraft);
    }
  };

  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    const onKeyDown = (e: KeyboardEvent) => keyHandlerRef.current(e);
    el.addEventListener("keydown", onKeyDown, true);
    return () => el.removeEventListener("keydown", onKeyDown, true);
  }, [composerRef]);

  const notifyDraftChanged = (next: string) => {
    if (dismissedSlashDraft !== null && next !== dismissedSlashDraft) setDismissedSlashDraft(null);
    if (dismissedMentionDraft !== null && next !== dismissedMentionDraft) {
      setDismissedMentionDraft(null);
    }
    setSlashActiveIdx(0);
  };

  const resetMenus = () => {
    setDismissedSlashDraft(null);
    setDismissedMentionDraft(null);
    setSlashActiveIdx(0);
    setMentionActiveIdx(0);
  };

  return {
    slashQuery,
    filteredSlash,
    isSlashMenuOpen,
    safeSlashIdx,
    activeMention,
    mentionItems,
    isMentionLoading,
    isMentionMenuOpen,
    safeMentionIdx,
    dispatchSlashCommand,
    handleSelectSlashItem,
    handleSelectMentionItem,
    notifyDraftChanged,
    resetMenus,
  };
}
