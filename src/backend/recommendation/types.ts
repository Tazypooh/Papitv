import { MediaItem } from "@/utils/mediaTypes";

export type TasteMediaType = "movie" | "show";

// A movie or show with everything the taste engine needs to score it.
export interface TasteTitle {
  key: string; // "<type>:<tmdbId>"
  tmdbId: string;
  type: TasteMediaType;
  title: string;
  year?: number;
  poster?: string;
  genres: number[]; // TMDB genre ids
  vote: number; // TMDB vote average, 0-10
  voteCount?: number;
  popularity?: number;
}

export interface RatedTitle {
  title: TasteTitle;
  stars: number; // 1-5
}

export interface PredictionResult {
  pct: number; // 0-100 "how likely you are to like it"
  stars: number; // 1-5 continuous prediction
  predStars: number; // 1-5 rounded
  confidence: number; // 0-100
}

export interface RecommendationItem {
  title: TasteTitle;
  media: MediaItem;
  matchPct: number;
}

export interface RecommendationFeed {
  forYou: RecommendationItem[];
  topMovies: RecommendationItem[];
  topShows: RecommendationItem[];
  ratedCount: number;
}
