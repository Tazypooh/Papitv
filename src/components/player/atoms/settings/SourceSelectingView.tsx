import { ReactNode, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";

import { getCachedMetadata } from "@/backend/helpers/providerApi";
import { isUnreliableSource, sourcePriorityScore, sourceReliability } from "@/backend/providers/sourceHealth";
import { Loading } from "@/components/layout/Loading";
import { useEmbedScraping, useSourceScraping } from "@/components/player/hooks/useSourceSelection";
import { Menu } from "@/components/player/internals/ContextMenu";
import { SelectableLink } from "@/components/player/internals/ContextMenu/Links";
import { useOverlayRouter } from "@/hooks/useOverlayRouter";
import { usePlayerStore } from "@/stores/player/store";
import { useSourceAvailability } from "@/stores/sourceAvailability";

export interface SourceSelectionViewProps {
  id: string;
  onChoose?: (id: string) => void;
}

export interface EmbedSelectionViewProps {
  id: string;
  sourceId: string | null;
}

export function EmbedOption(props: { embedId: string; url: string; sourceId: string; routerId: string }) {
  const { t } = useTranslation();
  const unknownEmbedName = t("player.menus.sources.unknownOption");

  const embedName = useMemo(() => {
    if (!props.embedId) return unknownEmbedName;
    const sourceMeta = getCachedMetadata().find((s) => s.id === props.embedId);
    return sourceMeta?.name ?? unknownEmbedName;
  }, [props.embedId, unknownEmbedName]);

  const { run, errored, loading, unverifiedAudio } = useEmbedScraping(props.routerId, props.sourceId, props.url, props.embedId);

  return (
    <>
      <SelectableLink loading={loading} error={errored} onClick={run}>
        <span className="flex flex-col">
          <span>{embedName}</span>
        </span>
      </SelectableLink>
      {unverifiedAudio ? <p role="status" className="px-3 py-2 text-sm text-type-secondary">{t("player.scraping.noVerifiedEnglish.text")}</p> : null}
    </>
  );
}

export function EmbedSelectionView({ sourceId, id }: EmbedSelectionViewProps) {
  const { t } = useTranslation();
  const router = useOverlayRouter(id);
  const { run, watching, notfound, loading, items, errored, unverifiedAudio } = useSourceScraping(sourceId, id);

  const sourceName = useMemo(() => {
    if (!sourceId) return "...";
    const sourceMeta = getCachedMetadata().find((s) => s.id === sourceId);
    return sourceMeta?.name ?? "...";
  }, [sourceId]);

  const lastSourceId = useRef<string | null>(null);
  useEffect(() => {
    if (lastSourceId.current === sourceId) return;
    lastSourceId.current = sourceId;
    if (!sourceId) return;
    run();
  }, [run, sourceId]);

  let content: ReactNode = null;
  if (loading)
    content = (
      <Menu.TextDisplay noIcon>
        <Loading />
      </Menu.TextDisplay>
    );
  else if (unverifiedAudio)
    content = <Menu.TextDisplay title={t("player.scraping.noVerifiedEnglish.title")}>{t("player.scraping.noVerifiedEnglish.text")}</Menu.TextDisplay>;
  else if (notfound)
    content = <Menu.TextDisplay title={t("player.menus.sources.noStream.title") ?? undefined}>{t("player.menus.sources.noStream.text")}</Menu.TextDisplay>;
  else if (items?.length === 0)
    content = <Menu.TextDisplay title={t("player.menus.sources.noEmbeds.title") ?? undefined}>{t("player.menus.sources.noEmbeds.text")}</Menu.TextDisplay>;
  else if (errored)
    content = <Menu.TextDisplay title={t("player.menus.sources.failed.title") ?? undefined}>{t("player.menus.sources.failed.text")}</Menu.TextDisplay>;
  else if (watching)
    content = null; // when it starts watching, empty the display
  else if (items && sourceId)
    content = items.map((v) => <EmbedOption key={`${v.embedId}-${v.url}`} embedId={v.embedId} url={v.url} routerId={id} sourceId={sourceId} />);

  return (
    <>
      <Menu.BackLink onClick={() => router.navigate("/source")}>{sourceName}</Menu.BackLink>
      <Menu.Section>{content}</Menu.Section>
    </>
  );
}

export function SourceSelectionView({ id, onChoose }: SourceSelectionViewProps) {
  const { t } = useTranslation();
  const router = useOverlayRouter(id);
  const metaType = usePlayerStore((s) => s.meta?.type);
  const currentSourceId = usePlayerStore((s) => s.sourceId);
  const statuses = useSourceAvailability((s) => s.statuses);
  const sources = useMemo(() => {
    if (!metaType) return [];
    const available = getCachedMetadata()
      .filter((v) => v.type === "source")
      .filter((v) => v.mediaTypes?.includes(metaType));
    const rank = (id: string, fallback: number) => sourcePriorityScore(id, fallback ?? 0);
    // Unknown sources have no reliability score yet, so they sit below sources
    // with a known good record instead of above them.
    const reliabilityValue = (id: string) => sourceReliability(id) ?? -1;
    // Only sources that actually returned a playable stream are listed, most
    // reliable first. Sources that failed or were never verified stay hidden.
    const working = available.filter((v) => statuses[v.id] === "success");
    // Drop sources with a poor track record; keep them only when nothing more
    // reliable worked, so the menu is never empty.
    const reliable = working.filter((v) => !isUnreliableSource(v.id));
    const listed = reliable.length > 0 ? reliable : working;
    // Same order the scrape uses (Cinejoy first, then the other proven
    // providers), best to worst; observed reliability only breaks ties.
    return [...listed].sort((a, b) => {
      const byRank = rank(b.id, b.rank) - rank(a.id, a.rank);
      if (byRank !== 0) return byRank;
      return reliabilityValue(b.id) - reliabilityValue(a.id);
    });
  }, [metaType, statuses]);

  const stillChecking = useMemo(
    () => Object.values(statuses).some((status) => status === "pending" || status === "waiting"),
    [statuses],
  );

  return (
    <>
      <Menu.BackLink onClick={() => router.navigate("/")}>{t("player.menus.sources.title")}</Menu.BackLink>
      <Menu.Section className="pb-4">
        {sources.length === 0 && stillChecking ? (
          <Menu.TextDisplay noIcon>
            <Loading />
          </Menu.TextDisplay>
        ) : null}
        {sources.length === 0 && !stillChecking ? (
          <Menu.TextDisplay title={t("player.menus.sources.noStream.title") ?? undefined}>
            {t("player.menus.sources.noStream.text")}
          </Menu.TextDisplay>
        ) : null}
        {sources.map((v) => {
          const reliability = sourceReliability(v.id);
          return (
            <SelectableLink
              key={v.id}
              onClick={() => {
                onChoose?.(v.id);
                router.navigate("/source/embeds");
              }}
              selected={v.id === currentSourceId}>
              <span className="flex items-center justify-between gap-2">
                <span className="truncate">{v.name}</span>
                <span className="flex shrink-0 items-center gap-2">
                  {reliability !== null ? (
                    <span
                      className={
                        reliability >= 70
                          ? "text-xs tabular-nums text-emerald-400"
                          : reliability >= 40
                            ? "text-xs tabular-nums text-yellow-400"
                            : "text-xs tabular-nums text-red-400"
                      }
                      aria-label="reliability">
                      {reliability}%
                    </span>
                  ) : null}
                  <span className="text-emerald-400" aria-label="has streams">
                    ✓
                  </span>
                </span>
              </span>
            </SelectableLink>
          );
        })}
      </Menu.Section>
    </>
  );
}
