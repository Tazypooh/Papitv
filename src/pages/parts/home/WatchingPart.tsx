import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { EditButton } from "@/components/buttons/EditButton";
import { Icons } from "@/components/Icon";
import { MediaRow } from "@/components/media/MediaRow";
import { useBookmarkStore } from "@/stores/bookmarks";
import { useProgressStore } from "@/stores/progress";
import { shouldShowProgress } from "@/stores/progress/utils";
import { MediaItem } from "@/utils/mediaTypes";

export function WatchingPart() {
  const { t } = useTranslation();
  const bookmarks = useBookmarkStore((s) => s.bookmarks);
  const progressItems = useProgressStore((s) => s.items);
  const removeItem = useProgressStore((s) => s.removeItem);
  const [editing, setEditing] = useState(false);

  const sortedProgressItems = useMemo(() => {
    let output: MediaItem[] = [];
    Object.entries(progressItems)
      .filter((entry) => shouldShowProgress(entry[1]).show)
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .forEach((entry) => {
        output.push({
          id: entry[0],
          ...entry[1],
        });
      });

    output = output.filter((v) => {
      const isBookMarked = !!bookmarks[v.id];
      return !isBookMarked;
    });
    return output;
  }, [progressItems, bookmarks]);

  if (sortedProgressItems.length === 0) return null;

  return (
    <div className="mt-10 sm:mt-12">
      <MediaRow
        title={t("home.continueWatching.sectionTitle")}
        icon={Icons.CLOCK}
        items={sortedProgressItems.map((media) => ({ media }))}
        closable={editing}
        onClose={(media) => removeItem(media.id)}
        action={<EditButton editing={editing} onEdit={setEditing} />}
      />
    </div>
  );
}
