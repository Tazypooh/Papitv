import { usePlayerStore } from "@/stores/player/store";

export function Title() {
  const title = usePlayerStore((s) => s.meta?.title);
  return <p className="max-w-[36vw] truncate sm:max-w-none">{title}</p>;
}
