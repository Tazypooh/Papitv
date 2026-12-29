import { FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { getWatchPartyParticipantId, joinWatchParty } from "@/backend/watchParty";
import { Icon, Icons } from "@/components/Icon";

export function WatchPartyPart() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const join = async (event: FormEvent) => {
    event.preventDefault();
    const roomCode = code.trim().toLowerCase();
    if (roomCode.length < 8 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const room = await joinWatchParty(roomCode, getWatchPartyParticipantId());
      const params = new URLSearchParams();
      params.set("party", room.id);
      navigate({ pathname: room.state.mediaPath, search: params.toString() });
    } catch {
      setError(t("player.watchParty.joinFailed"));
      setBusy(false);
    }
  };

  return (
    <div className="mb-8 sm:mb-10">
      <div className="rounded-xl border border-utils-divider bg-background-secondary px-3 py-3 sm:px-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-buttons-purple/15 text-lg text-buttons-purple">
              <Icon icon={Icons.WATCH_PARTY} />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-white">{t("home.watchParty.title")}</p>
              <p className="truncate text-xs text-type-secondary">{t("home.watchParty.description")}</p>
            </div>
          </div>
          <form className="flex w-full items-center gap-2 sm:w-auto" onSubmit={join}>
            <label className="sr-only" htmlFor="home-watch-party-code">
              {t("home.watchParty.joinLabel")}
            </label>
            <input
              id="home-watch-party-code"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={8}
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/[^a-f0-9]/gi, "").slice(0, 8))}
              placeholder={t("player.watchParty.codePlaceholder")}
              className="min-w-0 flex-1 rounded-lg border border-utils-divider bg-authentication-inputBg px-3 py-2 font-mono uppercase text-white placeholder:text-type-secondary sm:w-32 sm:flex-none"
            />
            <button
              type="submit"
              disabled={busy || code.trim().length < 8}
              className="shrink-0 rounded-lg bg-buttons-purple px-3 py-2 text-sm font-medium text-white hover:bg-buttons-purpleHover disabled:opacity-50">
              {busy ? t("player.watchParty.joining") : t("player.watchParty.join")}
            </button>
          </form>
        </div>
        {error ? (
          <p role="status" className="mt-2 text-xs text-type-secondary">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}
