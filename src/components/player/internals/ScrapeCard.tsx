import classNames from "classnames";
import { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { AUDIO_LANGUAGE_UNVERIFIED } from "@/backend/providers/audioVerification";
import { StatusCircle, StatusCircleProps } from "@/components/player/internals/StatusCircle";
import { Transition } from "@/components/utils/Transition";

export interface ScrapeItemProps {
  status: "failure" | "pending" | "notfound" | "success" | "waiting";
  name: string;
  id?: string;
  percentage?: number;
  error?: unknown;
  reason?: string;
  children?: ReactNode;
}

export interface ScrapeCardProps extends ScrapeItemProps {
  hasChildren?: boolean;
}

const statusTextMap: Partial<Record<ScrapeCardProps["status"], string>> = {
  notfound: "player.scraping.items.notFound",
  failure: "player.scraping.items.failure",
  pending: "player.scraping.items.pending",
};

const statusMap: Record<ScrapeCardProps["status"], StatusCircleProps["type"]> = {
  failure: "error",
  notfound: "noresult",
  pending: "loading",
  success: "success",
  waiting: "waiting",
};

function getErrorMessage(error: unknown): string | null {
  let message: string | null = null;
  if (error instanceof Error) message = error.message;
  else if (typeof error === "string") message = error;
  else if (error && typeof error === "object" && "message" in error && typeof error.message === "string") message = error.message;
  if (!message) return null;

  return message
    .replace(/https?:\/\/[^\s"'<>]+/g, (value) => {
      try {
        const url = new URL(value);
        return `${url.origin}${url.pathname}`;
      } catch {
        return "[provider URL]";
      }
    })
    .slice(0, 180);
}

export function ScrapeItem(props: ScrapeItemProps) {
  const { t } = useTranslation();
  const text = statusTextMap[props.status];
  const status = statusMap[props.status];
  const errorMessage = props.status === "failure" ? getErrorMessage(props.error) : null;
  const reasonMessage =
    props.reason === AUDIO_LANGUAGE_UNVERIFIED
      ? t("player.scraping.items.unverifiedAudio")
      : props.status === "notfound"
        ? getErrorMessage(props.reason)
        : null;

  return (
    <div className="grid gap-4 grid-cols-[auto,1fr]" data-source-id={props.id}>
      <StatusCircle type={status} percentage={props.percentage ?? 0} />
      <div>
        <p className={status === "loading" ? "text-white" : "text-type-secondary"}>{props.name}</p>
        <Transition animation="fade" show={!!text}>
          <p className="text-[15px] mt-1">{text ? t(text) : ""}</p>
        </Transition>
        {errorMessage ? <p className="text-xs mt-1 break-words">{errorMessage}</p> : null}
        {reasonMessage ? <p className="text-xs mt-1 break-words">{reasonMessage}</p> : null}
        {props.children}
      </div>
    </div>
  );
}

export function ScrapeCard(props: ScrapeCardProps) {
  return (
    <div data-source-id={props.id} className="w-80 mb-6">
      <div
        className={classNames({
          "!bg-opacity-100 py-6": props.hasChildren,
          "w-80 rounded-md px-6 bg-video-scraping-card bg-opacity-0": true,
        })}>
        <ScrapeItem {...props} />
      </div>
    </div>
  );
}
