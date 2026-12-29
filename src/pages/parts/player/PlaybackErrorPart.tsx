import { useTranslation } from "react-i18next";

import { Button } from "@/components/buttons/Button";
import { Icons } from "@/components/Icon";
import { IconPill } from "@/components/layout/IconPill";
import { useModal } from "@/components/overlays/Modal";
import { Paragraph } from "@/components/text/Paragraph";
import { Title } from "@/components/text/Title";
import { ErrorContainer, ErrorLayout } from "@/pages/layouts/ErrorLayout";
import { usePlayerStore } from "@/stores/player/store";

import { ErrorCardInModal } from "../errors/ErrorCard";

export function PlaybackErrorPart() {
  const { t } = useTranslation();
  const playbackError = usePlayerStore((s) => s.interface.error);
  const redisplaySource = usePlayerStore((s) => s.redisplaySource);
  const progressTime = usePlayerStore((s) => s.progress.time);
  const hasSource = usePlayerStore((s) => !!s.source);
  const modal = useModal("error");

  return (
    <ErrorLayout>
      <ErrorContainer>
        <IconPill icon={Icons.WAND}>{t("player.playbackError.badge")}</IconPill>
        <Title>{t("player.playbackError.title")}</Title>
        <Paragraph>{t(playbackError?.key === "unverified-audio-language" ? "player.scraping.noVerifiedEnglish.text" : "player.playbackError.text")}</Paragraph>
        <div className="flex flex-wrap justify-center gap-3">
          {hasSource ? (
            <Button onClick={() => redisplaySource(progressTime)} theme="purple" padding="md:px-12 p-2.5" className="mt-6">
              {t("player.playbackError.tryAgain")}
            </Button>
          ) : null}
          <Button href="/" theme="secondary" padding="md:px-12 p-2.5" className="mt-6">
            {t("player.playbackError.homeButton")}
          </Button>
          <Button onClick={() => modal.show()} theme="secondary" padding="md:px-12 p-2.5" className="mt-6">
            {t("errors.showError")}
          </Button>
        </div>
      </ErrorContainer>
      {/* Error */}
      <ErrorCardInModal onClose={() => modal.hide()} error={playbackError} id={modal.id} />
    </ErrorLayout>
  );
}
