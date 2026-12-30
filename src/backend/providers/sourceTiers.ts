// The permanent ledger of Papi TV's best sources. Every promoted source lives
// here with its curated rank and the playback evidence behind it, so the top
// tier stays organized and reviewed as new sources are added.
//
// Evidence counts are recorded as successes/failures from the device histories
// (Netlify build and FreeMilk preview). A source that proves reliable in the
// background belongs in a higher tier on the next review.

export interface TieredSourceEntry {
  id: string;
  rank: number;
  note: string;
}

export interface SourceTierGroup {
  tier: "lead" | "top" | "core";
  label: string;
  description: string;
  sources: TieredSourceEntry[];
}

export const SOURCE_TIER_RECORD: SourceTierGroup[] = [
  {
    tier: "lead",
    label: "Lead",
    description: "First pick on every title: clean audio, verified English tracks and the strongest hit rate.",
    sources: [
      { id: "vidnest-alfa", rank: 1000, note: "18/0 Netlify, 27/0 preview; two HLS variants (Multi/Original), clean audio. Lead source." },
      { id: "vidprime-echo", rank: 995, note: "23/0 Netlify, 29/0 preview; steady background performer." },
      { id: "tizen-allinone-vidrock", rank: 990, note: "62/0 Netlify, 22/0 preview; strongest raw hit count on the device." },
      { id: "cb-vidrock", rank: 985, note: "22/0 Netlify, 24/0 preview; independent scraper for the same reliable backend." },
      { id: "vidprime-pulse", rank: 980, note: "17/4 Netlify, 9/0 preview; reliable fallback in the VidPrime family." },
      { id: "vidprime-quasar", rank: 975, note: "4/0 Netlify; clean record when called." },
      { id: "vidnest-beta", rank: 965, note: "16/0 Netlify, 69/0 preview (VidNest FlixHQ); great video, audio can pitch high, so kept below Alfa." },
    ],
  },
  {
    tier: "top",
    label: "Top",
    description: "Proven top-tier families kept close to the leads; includes Cinejoy's server family.",
    sources: [
      { id: "cinejoy", rank: 960, note: "Cinejoy family lead; 6/5 Netlify, 4/1 preview. Family covers five servers so a dead server does not sink it." },
      { id: "cinejoy-light", rank: 959, note: "Cinejoy server; 5/5 Netlify, 5/1 preview." },
      { id: "cinejoy-nebula", rank: 958, note: "Cinejoy server; 0/31 Netlify, 0 preview sample — kept for recovery under the family." },
      { id: "cinejoy-solara", rank: 957, note: "Cinejoy server; 7/4 Netlify, 8/3 preview." },
      { id: "cinejoy-polaris", rank: 956, note: "Cinejoy server; 0/29 Netlify, 0 preview sample — kept for recovery under the family." },
      { id: "vidrock-lyra-english", rank: 955, note: "3/0 Netlify, 18/0 preview; English-pinned VidRock with verified audio." },
      { id: "tizen-allinone-purstream", rank: 954, note: "62/7 preview; verified playback on the preview proxy, awaiting a Netlify sample." },
    ],
  },
  {
    tier: "core",
    label: "Core",
    description: "The established reliable bench behind the top tiers; health history can lift them over time.",
    sources: [
      { id: "8stream", rank: 900, note: "LookMovie; 0/6 Netlify, 100/0 preview. Reliable on the preview proxy." },
      { id: "soapertv", rank: 899, note: "VidSpeed; 17/3 Netlify, 82/1 preview." },
      { id: "movy", rank: 898, note: "Movy HLS; kept for high-bitrate streams and subtitle support." },
      { id: "videasy", rank: 897, note: "Videasy multi-server HLS." },
      { id: "vidlink", rank: 896, note: "VidLink; 0/21 Netlify, 0 preview sample. Kept at the top of the bench for recovery." },
      { id: "7movies", rank: 895, note: "7Movies direct MP4 qualities." },
      { id: "vidzee", rank: 894, note: "Vidzee; 2/0 Netlify, 69/0 preview." },
      { id: "meowtv", rank: 892, note: "MeowTV; 0/24 Netlify, 38/0 preview. Kept for recovery." },
      { id: "vidfast", rank: 891, note: "VidFast; replaces retired Astra slot." },
      { id: "uwu", rank: 890, note: "Vumeto Kumo." },
      { id: "streamm4u", rank: 889, note: "Vumeto Flux." },
      { id: "vidy-miami", rank: 888, note: "Vumeto Vega." },
      { id: "moviebox-0930", rank: 887, note: "Vumeto Orion." },
      { id: "vumeto-scan", rank: 886, note: "Vumeto Auto discovery sweep." },
      { id: "zendub", rank: 885, note: "Zen anime dub; 14/4 Netlify, 67/2 preview." },
      { id: "zensub", rank: 884, note: "Zen anime sub; 14/4 Netlify, 34/2 preview." },
      { id: "8stream-1080p", rank: 883, note: "LookMovie 1080p quality lane; 62/2 preview." },
      { id: "8stream-720p", rank: 882, note: "LookMovie 720p quality lane; 80/0 preview." },
      { id: "8stream-480p", rank: 881, note: "LookMovie 480p quality lane; 56/2 preview." },
      { id: "dailymotion", rank: 880, note: "1/0 Netlify, 31/0 preview; reliable backup." },
      { id: "cb-moviesdrive", rank: 879, note: "1/0 Netlify, 15/3 preview; community provider with verified playback." },
    ],
  },
];

export const curatedSourceRanks: Record<string, number> = {};
for (const group of SOURCE_TIER_RECORD) {
  for (const entry of group.sources) {
    curatedSourceRanks[entry.id] = entry.rank;
  }
}
