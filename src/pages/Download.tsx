import { FormEvent, ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";

import { Icon, Icons } from "@/components/Icon";
import { SettingsCard } from "@/components/layout/SettingsCard";
import { ThinContainer } from "@/components/layout/ThinContainer";
import { Heading1 } from "@/components/utils/Text";
import { PageTitle } from "@/pages/parts/util/PageTitle";

import { SubPageLayout } from "./layouts/SubPageLayout";

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice?: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const OWNER_STORAGE_KEY = "papitv-owner-key";

const ACTION_BASE =
  "tabbable inline-flex items-center justify-center rounded-lg px-4 py-3 md:px-6 font-medium text-white transition-[transform,background-color] duration-100 active:scale-105";
const ACTION_PRIMARY = `${ACTION_BASE} bg-buttons-purple hover:bg-buttons-purpleHover`;
const ACTION_SECONDARY = `${ACTION_BASE} bg-buttons-cancel hover:bg-buttons-cancelHover`;

function ActionButton(props: { icon: Icons; children: ReactNode; onClick: () => void; className?: string }) {
  return (
    <button type="button" onClick={props.onClick} className={props.className ?? ACTION_PRIMARY}>
      <Icon icon={props.icon} className="mr-2 text-lg" />
      {props.children}
    </button>
  );
}

function ActionLink(props: { icon: Icons; children: ReactNode; href: string; className?: string; download?: string }) {
  return (
    <a href={props.href} download={props.download} className={props.className ?? ACTION_PRIMARY}>
      <Icon icon={props.icon} className="mr-2 text-lg" />
      {props.children}
    </a>
  );
}

// The server answers /api/owner?key=... with { ok: true } for the owner key.
// If that endpoint is missing (a plain static host), the key cannot be checked
// there and is accepted as typed - the build links still carry the key.
async function checkOwnerKey(key: string): Promise<"ok" | "invalid" | "unavailable"> {
  try {
    const response = await fetch(`/api/owner?key=${encodeURIComponent(key)}`, { cache: "no-store" });
    if (!response.ok) return "unavailable";
    if (!(response.headers.get("content-type") || "").includes("json")) return "unavailable";
    const data = (await response.json()) as { ok?: boolean };
    return data.ok === true ? "ok" : "invalid";
  } catch {
    return "unavailable";
  }
}

export function DownloadPage() {
  const { t } = useTranslation();
  const location = useLocation();
  const [installEvent, setInstallEvent] = useState<InstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(false);
  const [installStatus, setInstallStatus] = useState<string | null>(null);
  const [appUrl, setAppUrl] = useState("");
  const [copied, setCopied] = useState(false);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const [canShare, setCanShare] = useState(false);
  const [ownerKey, setOwnerKey] = useState<string | null>(null);
  const [ownerInput, setOwnerInput] = useState("");
  const [ownerFormOpen, setOwnerFormOpen] = useState(false);
  const [ownerStatus, setOwnerStatus] = useState<string | null>(null);
  const [ownerChecking, setOwnerChecking] = useState(false);
  const [zipBusy, setZipBusy] = useState<"idle" | "preparing" | "sharing">("idle");
  const [zipStatus, setZipStatus] = useState<string | null>(null);
  const processedOwnerKey = useRef<string | null>(null);

  const isIos = useMemo(() => {
    if (typeof navigator === "undefined") return false;
    const ua = navigator.userAgent || "";
    return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  }, []);

  useEffect(() => {
    setAppUrl(`${window.location.origin}/`);
    setCanShare(typeof navigator !== "undefined" && typeof navigator.share === "function");

    try {
      const standalone =
        window.matchMedia("(display-mode: standalone)").matches ||
        (navigator as unknown as { standalone?: boolean }).standalone === true;
      setInstalled(standalone);
    } catch {
      setInstalled(false);
    }

    function onInstallPrompt(event: Event) {
      // Chrome fires this when the app is installable: keep it for the button.
      event.preventDefault();
      setInstallEvent(event as InstallPromptEvent);
    }
    function onInstalled() {
      setInstalled(true);
      setInstallEvent(null);
      setInstallStatus(t("download.install.installed"));
    }

    window.addEventListener("beforeinstallprompt", onInstallPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onInstallPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, [t]);

  // Owner access: remembered per device, and accepted from "?key=..." links.
  useEffect(() => {
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem(OWNER_STORAGE_KEY);
    } catch {
      stored = null;
    }
    if (!stored) return;
    setOwnerKey(stored);
    void checkOwnerKey(stored).then((result) => {
      if (result !== "invalid") return;
      try {
        window.localStorage.removeItem(OWNER_STORAGE_KEY);
      } catch {
        // ignore
      }
      setOwnerKey((current) => (current === stored ? null : current));
    });
  }, []);

  useEffect(() => {
    const fromUrl = new URLSearchParams(location.search).get("key");
    if (!fromUrl || processedOwnerKey.current === fromUrl) return;
    processedOwnerKey.current = fromUrl;
    setOwnerChecking(true);
    void checkOwnerKey(fromUrl).then((result) => {
      setOwnerChecking(false);
      if (result === "invalid") {
        setOwnerStatus(t("download.owner.invalid"));
        return;
      }
      try {
        window.localStorage.setItem(OWNER_STORAGE_KEY, fromUrl);
      } catch {
        // ignore
      }
      setOwnerKey(fromUrl);
      setOwnerStatus(null);
    });
  }, [location.search, t]);

  const currentUrl = appUrl || (typeof window !== "undefined" ? `${window.location.origin}/` : "");

  const copyLink = useCallback(async () => {
    const url = appUrl || `${window.location.origin}/`;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        const input = document.createElement("textarea");
        input.value = url;
        input.setAttribute("readonly", "");
        input.style.position = "fixed";
        input.style.opacity = "0";
        document.body.appendChild(input);
        input.select();
        input.setSelectionRange(0, url.length);
        const ok = document.execCommand("copy");
        input.remove();
        if (!ok) throw new Error("copy unavailable");
      }
      setCopied(true);
      setCopyStatus(null);
      window.setTimeout(() => setCopied(false), 2400);
    } catch {
      setCopied(false);
      setCopyStatus(t("download.share.copyFailed"));
    }
  }, [appUrl, t]);

  const shareLink = useCallback(async () => {
    const url = appUrl || `${window.location.origin}/`;
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({ title: t("global.name"), text: t("download.share.shareText"), url });
      } catch {
        // Share sheet closed - nothing to do.
      }
      return;
    }
    void copyLink();
  }, [appUrl, copyLink, t]);

  const install = useCallback(async () => {
    if (!installEvent) return;
    setInstallStatus(t("download.install.installing"));
    try {
      await installEvent.prompt();
      const choice = await installEvent.userChoice;
      if (choice?.outcome === "accepted") {
        setInstalled(true);
        setInstallStatus(t("download.install.installed"));
      } else {
        setInstallStatus(t("download.install.dismissed"));
      }
    } catch {
      setInstallStatus(t("download.install.dismissed"));
    }
    setInstallEvent(null);
  }, [installEvent, t]);

  const unlockOwner = useCallback(
    async (event: FormEvent) => {
      event.preventDefault();
      const key = ownerInput.trim();
      if (!key || ownerChecking) return;
      setOwnerChecking(true);
      setOwnerStatus(null);
      const result = await checkOwnerKey(key);
      setOwnerChecking(false);
      if (result === "invalid") {
        setOwnerStatus(t("download.owner.invalid"));
        return;
      }
      try {
        window.localStorage.setItem(OWNER_STORAGE_KEY, key);
      } catch {
        // ignore
      }
      setOwnerKey(key);
      setOwnerInput("");
      setOwnerFormOpen(false);
    },
    [ownerChecking, ownerInput, t],
  );

  const forgetOwner = useCallback(() => {
    try {
      window.localStorage.removeItem(OWNER_STORAGE_KEY);
    } catch {
      // ignore
    }
    setOwnerKey(null);
    setOwnerStatus(null);
    setZipStatus(null);
    setZipBusy("idle");
  }, []);

  const zipHref = ownerKey ? `/papi-tv-netlify.zip?key=${encodeURIComponent(ownerKey)}` : "/papi-tv-netlify.zip";
  const deployHref = ownerKey ? `/zip.html?key=${encodeURIComponent(ownerKey)}` : "/zip.html";

  // A plain download link does nothing in some in-app browsers, so the ZIP is
  // fetched first and handed to the share sheet (Save to Files / AirDrop), with
  // a blob download as the fallback.
  const downloadZip = useCallback(async () => {
    if (!ownerKey || zipBusy !== "idle") return;
    setZipBusy("preparing");
    setZipStatus(t("download.files.preparing"));
    try {
      const response = await fetch(`/papi-tv-netlify.zip?key=${encodeURIComponent(ownerKey)}`, { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      const file = new File([blob], "papi-tv-netlify.zip", { type: "application/zip" });
      if (typeof navigator !== "undefined" && typeof navigator.share === "function" && navigator.canShare?.({ files: [file] })) {
        setZipBusy("sharing");
        setZipStatus(t("download.files.sharing"));
        try {
          await navigator.share({ files: [file], title: "Papi TV build" });
          setZipStatus(t("download.files.shared"));
        } catch (shareError) {
          if (shareError && (shareError as Error).name === "AbortError") {
            setZipStatus(t("download.files.cancelled"));
          } else {
            // Share was blocked: fall back to a normal download.
            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = url;
            link.download = "papi-tv-netlify.zip";
            document.body.appendChild(link);
            link.click();
            link.remove();
            window.setTimeout(() => URL.revokeObjectURL(url), 60000);
            setZipStatus(t("download.files.downloaded"));
          }
        }
      } else {
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = "papi-tv-netlify.zip";
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 60000);
        setZipStatus(t("download.files.downloaded"));
      }
    } catch {
      setZipStatus(t("download.files.failed"));
    }
    setZipBusy("idle");
  }, [ownerKey, t, zipBusy]);

  return (
    <SubPageLayout>
      <PageTitle subpage k="global.pages.download" />
      <ThinContainer>
        <Heading1>{t("download.title")}</Heading1>
        <p className="mb-12 max-w-[640px] text-type-secondary">{t("download.subtitle")}</p>

        <div className="space-y-6">
          <SettingsCard>
            <div className="flex items-start gap-4">
              <span className="text-3xl text-buttons-purple">
                <Icon icon={Icons.DOWNLOAD} />
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="text-xl font-bold text-white">{t("download.install.title")}</h2>
                <p className="mt-2 text-sm leading-relaxed text-type-secondary">
                  {installed ? t("download.install.installed") : isIos ? t("download.install.iosSteps") : t("download.install.otherSteps")}
                </p>
                <p className="mt-2 text-sm leading-relaxed text-type-secondary">{t("download.install.hint")}</p>

                {!installed ? (
                  <div className="mt-5 flex flex-wrap gap-3">
                    {installEvent ? <ActionButton icon={Icons.DOWNLOAD} onClick={() => void install()}>{t("download.install.button")}</ActionButton> : null}
                    {canShare ? (
                      <ActionButton icon={Icons.UPLOAD} onClick={() => void shareLink()} className={installEvent ? ACTION_SECONDARY : ACTION_PRIMARY}>
                        {t("download.install.shareButton")}
                      </ActionButton>
                    ) : null}
                  </div>
                ) : null}

                {installStatus ? (
                  <p role="status" className="mt-4 text-sm text-type-secondary">
                    {installStatus}
                  </p>
                ) : null}
              </div>
            </div>
          </SettingsCard>

          <SettingsCard>
            <div className="flex items-start gap-4">
              <span className="text-3xl text-buttons-purple">
                <Icon icon={Icons.LINK} />
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="text-xl font-bold text-white">{t("download.share.title")}</h2>
                <p className="mt-2 text-sm leading-relaxed text-type-secondary">{t("download.share.hint")}</p>
                <div className="mt-5 flex flex-col gap-3 sm:flex-row">
                  <input
                    readOnly
                    value={currentUrl}
                    aria-label={t("download.share.title")}
                    onFocus={(event) => event.currentTarget.select()}
                    className="min-w-0 flex-1 rounded-lg border border-utils-divider bg-authentication-inputBg px-4 py-3 text-sm text-white"
                  />
                  <div className="flex flex-wrap gap-3">
                    <ActionButton icon={copied ? Icons.CHECKMARK : Icons.COPY} onClick={() => void copyLink()}>
                      {copied ? t("download.share.copied") : t("download.share.copy")}
                    </ActionButton>
                    {canShare ? (
                      <ActionButton icon={Icons.UPLOAD} onClick={() => void shareLink()} className={ACTION_SECONDARY}>
                        {t("download.share.shareButton")}
                      </ActionButton>
                    ) : null}
                  </div>
                </div>
                {copyStatus ? (
                  <p role="status" className="mt-3 text-sm text-type-secondary">
                    {copyStatus}
                  </p>
                ) : null}
              </div>
            </div>
          </SettingsCard>

          {ownerKey ? (
            <>
              <SettingsCard>
                <div className="flex items-start gap-4">
                  <span className="text-3xl text-buttons-purple">
                    <Icon icon={Icons.FILE} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <h2 className="text-xl font-bold text-white">{t("download.files.title")}</h2>
                    <p className="mt-2 text-sm leading-relaxed text-type-secondary">{t("download.files.hint")}</p>
                    <div className="mt-5 flex flex-wrap gap-3">
                      <ActionButton icon={Icons.DOWNLOAD} onClick={() => void downloadZip()} className={`${ACTION_PRIMARY} ${zipBusy !== "idle" ? "opacity-60" : ""}`}>
                        {zipBusy === "preparing" ? t("download.files.preparingShort") : t("download.files.zip")}
                      </ActionButton>
                      <ActionLink icon={Icons.UPLOAD} href={deployHref} className={ACTION_SECONDARY}>
                        {t("download.files.deploy")}
                      </ActionLink>
                    </div>
                    {zipStatus ? (
                      <p role="status" className="mt-3 text-sm text-type-secondary">
                        {zipStatus}
                      </p>
                    ) : null}
                    <p className="mt-3 text-xs text-type-secondary">
                      <a className="tabbable underline underline-offset-4 hover:text-white" href={zipHref} download="papi-tv-netlify.zip">
                        {t("download.files.direct")}
                      </a>
                    </p>
                  </div>
                </div>
              </SettingsCard>
              <div className="flex flex-wrap items-center justify-center gap-3 text-xs text-type-secondary">
                <span>{t("download.owner.active")}</span>
                <button type="button" onClick={forgetOwner} className="tabbable underline underline-offset-4 hover:text-white">
                  {t("download.owner.forget")}
                </button>
              </div>
            </>
          ) : (
            <div className="pt-4">
              {ownerFormOpen ? (
                <SettingsCard>
                  <h2 className="text-lg font-bold text-white">{t("download.owner.title")}</h2>
                  <p className="mt-1 text-sm text-type-secondary">{t("download.owner.hint")}</p>
                  <form className="mt-4 flex flex-col gap-3 sm:flex-row" onSubmit={(event) => void unlockOwner(event)}>
                    <input
                      type="password"
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={ownerInput}
                      onChange={(event) => setOwnerInput(event.target.value)}
                      placeholder={t("download.owner.placeholder")}
                      aria-label={t("download.owner.placeholder")}
                      className="min-w-0 flex-1 rounded-lg border border-utils-divider bg-authentication-inputBg px-4 py-3 text-sm text-white"
                    />
                    <button type="submit" disabled={ownerChecking || !ownerInput.trim()} className={`${ACTION_PRIMARY} disabled:opacity-60`}>
                      {ownerChecking ? t("download.owner.checking") : t("download.owner.unlock")}
                    </button>
                  </form>
                  {ownerStatus ? (
                    <p role="status" className="mt-3 text-sm text-type-secondary">
                      {ownerStatus}
                    </p>
                  ) : null}
                </SettingsCard>
              ) : (
                <div className="text-center">
                  <button
                    type="button"
                    onClick={() => setOwnerFormOpen(true)}
                    className="tabbable rounded px-2 py-1 text-sm text-type-secondary underline-offset-4 hover:text-white hover:underline">
                    {t("download.owner.link")}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </ThinContainer>
    </SubPageLayout>
  );
}
