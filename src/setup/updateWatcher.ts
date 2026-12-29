const CHECK_INTERVAL_MS = 15_000;
const RELOAD_GUARD_MS = 7_000;

const currentBuild = document.querySelector<HTMLMetaElement>('meta[name="app-build"]')?.content ?? "";
let checking = false;
let reloading = false;
let retryTimer: number | undefined;

function markReloadAttempt() {
  try {
    sessionStorage.setItem("papi-update-reload", String(Date.now()));
  } catch {
    // Private browsing may block session storage; the reload still works.
  }
}

function reloadAttemptIsRecent(): boolean {
  try {
    const value = Number(sessionStorage.getItem("papi-update-reload") ?? "0");
    return Number.isFinite(value) && Date.now() - value < RELOAD_GUARD_MS;
  } catch {
    return false;
  }
}

async function reloadToLatest() {
  if (reloading) return;
  markReloadAttempt();
  reloading = true;
  try {
    if ("serviceWorker" in navigator) {
      const registration = await navigator.serviceWorker.getRegistration();
      if (registration) {
        try {
          await registration.update();
        } catch {
          // The reload below still gets the new build when there is a network.
        }
        if (registration.waiting) {
          registration.waiting.postMessage({ type: "SKIP_WAITING" });
        }
        await new Promise<void>((resolve) => {
          if (!navigator.serviceWorker.controller) {
            resolve();
            return;
          }
          const done = () => {
            navigator.serviceWorker.removeEventListener("controllerchange", done);
            resolve();
          };
          navigator.serviceWorker.addEventListener("controllerchange", done);
          window.setTimeout(done, 2000);
        });
      }
    }
  } catch {
    // Fall through to a plain reload.
  }
  window.location.reload();
}

async function checkForUpdate() {
  if (!currentBuild || checking || reloading) return;
  if (typeof navigator !== "undefined" && "onLine" in navigator && !navigator.onLine) return;
  checking = true;
  try {
    const response = await fetch(`/version.json?t=${Date.now()}`, {
      cache: "no-store",
      headers: { "cache-control": "no-cache" },
    });
    if (!response.ok) return;
    const data = (await response.json()) as { id?: string } | null;
    if (!data?.id || data.id === currentBuild) return;
    if (reloadAttemptIsRecent()) {
      // A previous reload may have been answered by the old service worker.
      // Let it settle, then try once more instead of looping.
      if (retryTimer === undefined) {
        retryTimer = window.setTimeout(() => {
          retryTimer = undefined;
          reloading = false;
          void checkForUpdate();
        }, 2800);
      }
      return;
    }
    await reloadToLatest();
  } catch {
    // Offline or a transient network error: check again later.
  } finally {
    checking = false;
  }
}

if (currentBuild) {
  let hadController = false;
  if ("serviceWorker" in navigator) {
    hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController) {
        hadController = true;
        return;
      }
      if (!reloading) void checkForUpdate();
    });
  }

  window.setTimeout(() => void checkForUpdate(), 1200);
  window.setInterval(() => void checkForUpdate(), CHECK_INTERVAL_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void checkForUpdate();
  });
  window.addEventListener("focus", () => void checkForUpdate());
  window.addEventListener("online", () => void checkForUpdate());
  window.addEventListener("pageshow", () => void checkForUpdate());
}
