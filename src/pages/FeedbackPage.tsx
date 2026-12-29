import { FormEvent, ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  FeedbackAuthError,
  FeedbackCategory,
  FeedbackItem,
  FeedbackRequestError,
  deleteFeedback,
  fetchFeedback,
  submitFeedback,
} from "@/backend/feedback";
import { Icon, Icons } from "@/components/Icon";
import { SettingsCard } from "@/components/layout/SettingsCard";
import { Spinner } from "@/components/layout/Spinner";
import { ThinContainer } from "@/components/layout/ThinContainer";
import { Heading1 } from "@/components/utils/Text";
import { PageTitle } from "@/pages/parts/util/PageTitle";

import { SubPageLayout } from "./layouts/SubPageLayout";

const OWNER_STORAGE_KEY = "papitv-owner-key";
const MAX_MESSAGE_LENGTH = 2000;
const MAX_NAME_LENGTH = 60;
const CATEGORIES: FeedbackCategory[] = ["feedback", "suggestion", "recommendation"];
const HOST_TAP_COUNT = 5;
const HOST_TAP_WINDOW_MS = 2500;

const ACTION_BASE =
  "tabbable inline-flex items-center justify-center rounded-lg px-4 py-3 md:px-6 font-medium text-white transition-[transform,background-color] duration-100 active:scale-105";
const ACTION_PRIMARY = `${ACTION_BASE} bg-buttons-purple hover:bg-buttons-purpleHover`;
const CHIP_BASE = "tabbable rounded-full border px-4 py-2 text-sm font-medium transition-colors duration-100";
const CHIP_ACTIVE = "border-buttons-purple bg-buttons-purple text-white";
const CHIP_IDLE = "border-utils-divider text-type-secondary hover:border-type-secondary hover:text-white";
const INPUT_CLASS =
  "w-full rounded-lg border border-utils-divider bg-authentication-inputBg px-4 py-3 text-sm text-white placeholder:text-type-secondary focus:border-buttons-purple focus:outline-none";

function formatDate(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "";
  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toLocaleString();
  }
}

function HostButton(props: { children: ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      disabled={props.disabled}
      className="tabbable rounded-lg border border-utils-divider px-3 py-2 text-xs font-medium text-type-secondary transition-colors duration-100 hover:border-type-secondary hover:text-white disabled:opacity-60">
      {props.children}
    </button>
  );
}

export function FeedbackPage() {
  const { t } = useTranslation();

  const [category, setCategory] = useState<FeedbackCategory>("feedback");
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [sendStatus, setSendStatus] = useState<"idle" | "sent" | "error">("idle");
  const [sendError, setSendError] = useState("");

  // The host inbox stays completely hidden until the heading is tapped
  // several times in a row.
  const [hostOpen, setHostOpen] = useState(false);
  const [hostKey, setHostKey] = useState<string | null>(null);
  const [checkingStored, setCheckingStored] = useState(false);
  const [hostInput, setHostInput] = useState("");
  const [hostChecking, setHostChecking] = useState(false);
  const [hostStatus, setHostStatus] = useState<{ tone: "error" | "info"; text: string } | null>(null);
  const [items, setItems] = useState<FeedbackItem[] | null>(null);
  const [loadingInbox, setLoadingInbox] = useState(false);
  const [inboxError, setInboxError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Record<string, boolean>>({});
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const tapCount = useRef(0);
  const tapTimer = useRef<number | undefined>(undefined);

  useEffect(
    () => () => {
      if (tapTimer.current) window.clearTimeout(tapTimer.current);
    },
    [],
  );

  const forgetHostKey = useCallback(() => {
    try {
      window.localStorage.removeItem(OWNER_STORAGE_KEY);
    } catch {
      // Storage blocked.
    }
  }, []);

  const chooseCategory = useCallback((next: FeedbackCategory) => {
    setCategory(next);
    setSendStatus((current) => (current === "sent" ? "idle" : current));
  }, []);

  const send = useCallback(async () => {
    if (sending) return;
    const trimmed = message.trim();
    if (!trimmed) return;
    setSending(true);
    setSendStatus("idle");
    setSendError("");
    try {
      await submitFeedback({ message: trimmed, name: name.trim(), category });
      setMessage("");
      setSendStatus("sent");
      if (hostOpen && hostKey) {
        fetchFeedback(hostKey)
          .then((list) => setItems(list))
          .catch(() => undefined);
      }
    } catch (error) {
      setSendStatus("error");
      setSendError(error instanceof FeedbackRequestError ? error.message : t("feedback.form.failed"));
    } finally {
      setSending(false);
    }
  }, [category, hostKey, hostOpen, message, name, sending, t]);

  const onSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      void send();
    },
    [send],
  );

  const loadStoredHostKey = useCallback(() => {
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem(OWNER_STORAGE_KEY);
    } catch {
      stored = null;
    }
    if (!stored) return;
    const key = stored;
    setCheckingStored(true);
    fetchFeedback(key)
      .then((list) => {
        setHostKey(key);
        setItems(list);
        setInboxError(null);
      })
      .catch((error) => {
        if (error instanceof FeedbackAuthError) {
          forgetHostKey();
          return;
        }
        setHostKey(key);
        setInboxError(t("feedback.host.loadFailed"));
      })
      .finally(() => setCheckingStored(false));
  }, [forgetHostKey, t]);

  const handleSecretTap = useCallback(() => {
    tapCount.current += 1;
    if (tapTimer.current) window.clearTimeout(tapTimer.current);
    if (tapCount.current >= HOST_TAP_COUNT) {
      tapCount.current = 0;
      setHostOpen(true);
      setHostStatus(null);
      if (!hostKey) loadStoredHostKey();
      return;
    }
    tapTimer.current = window.setTimeout(() => {
      tapCount.current = 0;
      tapTimer.current = undefined;
    }, HOST_TAP_WINDOW_MS);
  }, [hostKey, loadStoredHostKey]);

  const unlockHost = useCallback(
    async (event?: FormEvent<HTMLFormElement>) => {
      event?.preventDefault();
      const key = hostInput.trim();
      if (!key || hostChecking) return;
      setHostChecking(true);
      setHostStatus(null);
      try {
        const list = await fetchFeedback(key);
        try {
          window.localStorage.setItem(OWNER_STORAGE_KEY, key);
        } catch {
          // Storage blocked; the inbox still opens for this visit.
        }
        setHostKey(key);
        setItems(list);
        setHostInput("");
        setInboxError(null);
        setDeleteError(null);
      } catch (error) {
        setHostStatus({
          tone: "error",
          text: error instanceof FeedbackAuthError ? t("feedback.host.invalid") : t("feedback.host.loadFailed"),
        });
      } finally {
        setHostChecking(false);
      }
    },
    [hostChecking, hostInput, t],
  );

  const refreshInbox = useCallback(async () => {
    if (!hostKey || loadingInbox) return;
    setLoadingInbox(true);
    setInboxError(null);
    setDeleteError(null);
    try {
      setItems(await fetchFeedback(hostKey));
    } catch (error) {
      if (error instanceof FeedbackAuthError) {
        forgetHostKey();
        setHostKey(null);
        setItems(null);
        setHostStatus({ tone: "error", text: t("feedback.host.invalid") });
      } else {
        setInboxError(t("feedback.host.loadFailed"));
      }
    } finally {
      setLoadingInbox(false);
    }
  }, [forgetHostKey, hostKey, loadingInbox, t]);

  const lockHost = useCallback(() => {
    forgetHostKey();
    setHostKey(null);
    setItems(null);
    setInboxError(null);
    setDeleteError(null);
    setHostStatus(null);
    setHostInput("");
    setHostOpen(false);
  }, [forgetHostKey]);

  const dismiss = useCallback(
    async (id: string) => {
      if (!hostKey || deleting[id]) return;
      setDeleting((current) => ({ ...current, [id]: true }));
      setDeleteError(null);
      try {
        await deleteFeedback(hostKey, id);
        setItems((current) => (current ? current.filter((item) => item.id !== id) : current));
      } catch (error) {
        if (error instanceof FeedbackAuthError) {
          forgetHostKey();
          setHostKey(null);
          setItems(null);
          setHostStatus({ tone: "error", text: t("feedback.host.invalid") });
        } else {
          setDeleteError(t("feedback.host.removeFailed"));
        }
      } finally {
        setDeleting((current) => {
          const next = { ...current };
          delete next[id];
          return next;
        });
      }
    },
    [deleting, forgetHostKey, hostKey, t],
  );

  return (
    <SubPageLayout>
      <PageTitle subpage k="global.pages.feedback" />
      <ThinContainer>
        <div className="select-none touch-manipulation" onClick={handleSecretTap}>
          <Heading1>{t("feedback.title")}</Heading1>
        </div>
        <p className="mb-10 max-w-[640px] text-type-secondary">{t("feedback.subtitle")}</p>

        <form onSubmit={onSubmit}>
          <SettingsCard>
            <p className="mb-2 text-sm font-medium text-white">{t("feedback.form.kindLabel")}</p>
            <div className="flex flex-wrap gap-2">
              {CATEGORIES.map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={category === value}
                  onClick={() => chooseCategory(value)}
                  className={`${CHIP_BASE} ${category === value ? CHIP_ACTIVE : CHIP_IDLE}`}>
                  {t(`feedback.categories.${value}`)}
                </button>
              ))}
            </div>

            <label htmlFor="feedback-message" className="mb-2 mt-6 block text-sm font-medium text-white">
              {t("feedback.form.messageLabel")}
            </label>
            <textarea
              id="feedback-message"
              name="message"
              value={message}
              rows={5}
              maxLength={MAX_MESSAGE_LENGTH}
              onChange={(event) => {
                setMessage(event.target.value);
                setSendStatus((current) => (current === "sent" ? "idle" : current));
              }}
              placeholder={t("feedback.form.messagePlaceholder")}
              className={`${INPUT_CLASS} min-h-[140px] resize-y leading-relaxed`}
            />
            <p className="mt-1 text-right text-xs text-type-secondary" aria-hidden="true">
              {t("feedback.form.charCount", { count: message.length, max: MAX_MESSAGE_LENGTH })}
            </p>

            <label htmlFor="feedback-name" className="mb-2 mt-4 block text-sm font-medium text-white">
              {t("feedback.form.nameLabel")}
            </label>
            <input
              id="feedback-name"
              name="name"
              type="text"
              value={name}
              maxLength={MAX_NAME_LENGTH}
              autoComplete="nickname"
              onChange={(event) => {
                setName(event.target.value);
                setSendStatus((current) => (current === "sent" ? "idle" : current));
              }}
              placeholder={t("feedback.form.namePlaceholder")}
              className={INPUT_CLASS}
            />

            <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <button type="submit" disabled={sending || !message.trim()} className={`${ACTION_PRIMARY} disabled:cursor-not-allowed disabled:opacity-60`}>
                {sending ? <Spinner className="mr-2 text-lg" /> : <Icon icon={Icons.FEEDBACK} className="mr-2 text-lg" />}
                {sending ? t("feedback.form.sending") : t("feedback.form.submit")}
              </button>
              {sendStatus === "sent" ? (
                <p role="status" className="flex items-center gap-2 text-sm text-green-400">
                  <Icon icon={Icons.CIRCLE_CHECK} />
                  {t("feedback.form.sent")}
                </p>
              ) : null}
              {sendStatus === "error" ? (
                <p role="alert" className="text-sm text-type-danger">
                  {sendError}
                </p>
              ) : null}
            </div>
          </SettingsCard>
        </form>

        {hostOpen ? (
          <div className="mt-14">
            {checkingStored && !hostKey ? (
              <div className="flex justify-center py-6">
                <Spinner className="text-xl text-white" />
              </div>
            ) : hostKey ? (
              <SettingsCard>
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="flex items-start gap-4">
                    <span className="text-3xl text-buttons-purple">
                      <Icon icon={Icons.LOCK} />
                    </span>
                    <div>
                      <h2 className="text-xl font-bold text-white">{t("feedback.host.title")}</h2>
                      <p className="mt-1 text-sm text-type-secondary">{t("feedback.host.hint")}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <HostButton onClick={() => void refreshInbox()} disabled={loadingInbox}>
                      {loadingInbox ? t("feedback.host.refreshing") : t("feedback.host.refresh")}
                    </HostButton>
                    <HostButton onClick={lockHost}>{t("feedback.host.lock")}</HostButton>
                  </div>
                </div>

                {inboxError ? (
                  <div className="mt-5 flex flex-wrap items-center gap-3 text-sm text-type-danger">
                    <span>{inboxError}</span>
                    <button
                      type="button"
                      onClick={() => void refreshInbox()}
                      className="tabbable underline underline-offset-4 hover:text-white">
                      {t("feedback.host.retry")}
                    </button>
                  </div>
                ) : null}
                {deleteError ? (
                  <p role="alert" className="mt-4 text-sm text-type-danger">
                    {deleteError}
                  </p>
                ) : null}

                <div className="mt-6">
                  {loadingInbox && items === null ? (
                    <div className="flex justify-center py-8">
                      <Spinner className="text-2xl text-white" />
                    </div>
                  ) : items && items.length > 0 ? (
                    <>
                      <p className="mb-3 text-xs font-bold uppercase tracking-wide text-type-secondary">
                        {t("feedback.host.count", { count: items.length })}
                      </p>
                      <ul className="space-y-3">
                        {items.map((item) => (
                          <li
                            key={item.id}
                            className="flex items-start gap-3 rounded-lg border border-utils-divider bg-authentication-inputBg/60 p-4">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2 text-xs text-type-secondary">
                                <span className="rounded-full border border-utils-divider px-2 py-0.5 font-semibold uppercase tracking-wide text-white">
                                  {t(`feedback.categories.${item.category}`)}
                                </span>
                                {item.name ? <span className="font-medium text-white">{item.name}</span> : null}
                                <span>{formatDate(item.createdAt)}</span>
                              </div>
                              <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed text-white">{item.message}</p>
                            </div>
                            <button
                              type="button"
                              onClick={() => void dismiss(item.id)}
                              disabled={!!deleting[item.id]}
                              aria-label={t("feedback.host.dismiss")}
                              title={t("feedback.host.dismiss")}
                              className="tabbable shrink-0 rounded-full p-2 text-type-secondary transition-colors duration-100 hover:bg-utils-divider/30 hover:text-white disabled:opacity-50">
                              <Icon icon={Icons.X} className="text-base" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : items ? (
                    <p className="py-6 text-center text-sm text-type-secondary">{t("feedback.host.empty")}</p>
                  ) : null}
                </div>

                <div className="mt-6 text-center">
                  <button
                    type="button"
                    onClick={() => setHostOpen(false)}
                    className="tabbable text-xs text-type-secondary underline-offset-4 hover:text-white hover:underline">
                    {t("feedback.host.close")}
                  </button>
                </div>
              </SettingsCard>
            ) : (
              <SettingsCard>
                <h2 className="text-lg font-bold text-white">{t("feedback.host.title")}</h2>
                <p className="mt-1 text-sm text-type-secondary">{t("feedback.host.keyHint")}</p>
                <form className="mt-4 flex flex-col gap-3 sm:flex-row" onSubmit={(event) => void unlockHost(event)}>
                  <input
                    type="password"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={hostInput}
                    onChange={(event) => setHostInput(event.target.value)}
                    placeholder={t("feedback.host.keyPlaceholder")}
                    aria-label={t("feedback.host.keyPlaceholder")}
                    className="min-w-0 flex-1 rounded-lg border border-utils-divider bg-authentication-inputBg px-4 py-3 text-sm text-white"
                  />
                  <button type="submit" disabled={hostChecking || !hostInput.trim()} className={`${ACTION_PRIMARY} disabled:opacity-60`}>
                    {hostChecking ? t("feedback.host.checking") : t("feedback.host.unlock")}
                  </button>
                </form>
                {hostStatus ? (
                  <p role="status" className={`mt-3 text-sm ${hostStatus.tone === "error" ? "text-type-danger" : "text-type-secondary"}`}>
                    {hostStatus.text}
                  </p>
                ) : null}
                <div className="mt-4 text-center">
                  <button
                    type="button"
                    onClick={() => setHostOpen(false)}
                    className="tabbable text-xs text-type-secondary underline-offset-4 hover:text-white hover:underline">
                    {t("feedback.host.close")}
                  </button>
                </div>
              </SettingsCard>
            )}
          </div>
        ) : null}
      </ThinContainer>
    </SubPageLayout>
  );
}
