import countryLanguages, { LanguageObj } from "@ladjs/country-language";
import { getTag } from "@sozialhelden/ietf-language-tags";

const languageOrder = ["en", "zh", "hi", "fr", "de", "nl", "pt"];

// mapping of language code to country code.
// multiple mappings can exist, since languages are spoken in multiple countries.
// This mapping purely exists to prioritize a country over another in languages where the base language code does
// not contain a region (i.e. if the language code is zh-Hant where Hant is a script) or if the region in the language code is incorrect
// iso639_1 -> iso3166 Alpha-2
const countryPriority: Record<string, string> = {
  zh: "cn",
  nv: "us",
};

// list of iso639_1 Alpha-2 codes used as default languages
const defaultLanguageCodes: string[] = [
  "ar-SA",
  "bg-BG",
  "bn-BD",
  "cs-CZ",
  "ca-AD",
  "de-DE",
  "el-GR",
  "en-US",
  "es-ES",
  "et-EE",
  "fa-IR",
  "fr-FR",
  "gl-ES",
  "gu-IN",
  "he-IL",
  "id-ID",
  "it-IT",
  "ja-JP",
  "ko-KR",
  "lv-LV",
  "ne-NP",
  "nl-NL",
  "pl-PL",
  "pt-BR",
  "ru-RU",
  "sl-SI",
  "sv-SE",
  "ta-LK",
  "th-TH",
  "tr-TR",
  "vi-VN",
  "zh-CN",
  "nv-US",
];

export function isEnglishLanguage(locale?: string | null): boolean {
  if (!locale) return false;
  const normalized = locale.trim().toLowerCase().replace(/_/g, "-");
  return normalized === "en" || normalized === "eng" || normalized === "english" || normalized.startsWith("en-") || normalized.startsWith("eng-") || normalized.startsWith("english ");
}

export function isEnglishAudioTrack(language?: string | null, label?: string | null): boolean {
  const declaredLanguage = language?.trim();
  return declaredLanguage ? isEnglishLanguage(declaredLanguage) : isEnglishLanguage(label);
}

const unknownLanguageCodes = new Set(["", "und", "unknown", "undefined", "unk", "mul", "zxx", "n/a", "na"]);

export function isKnownLanguageCode(language?: string | null): boolean {
  const normalized = language?.trim().toLowerCase().replace(/_/g, "-");
  return !!normalized && !unknownLanguageCodes.has(normalized);
}

const languageCodeAliases: Record<string, string> = {
  eng: "en",
  hin: "hi",
  jpn: "ja",
  spa: "es",
  fra: "fr",
  fre: "fr",
  deu: "de",
  ger: "de",
  ita: "it",
  por: "pt",
  rus: "ru",
  ara: "ar",
  kor: "ko",
  zho: "zh",
  chi: "zh",
  tam: "ta",
  tel: "te",
  ben: "bn",
  kan: "kn",
  mal: "ml",
  mar: "mr",
  guj: "gu",
  pan: "pa",
  pun: "pa",
  urd: "ur",
  tur: "tr",
  vie: "vi",
  tha: "th",
  ind: "id",
  fil: "tl",
  pol: "pl",
  dut: "nl",
  nld: "nl",
  swe: "sv",
  nor: "no",
  dan: "da",
  fin: "fi",
  cze: "cs",
  ces: "cs",
  hun: "hu",
  gre: "el",
  ell: "el",
  heb: "he",
  ron: "ro",
  rum: "ro",
  bul: "bg",
  ukr: "uk",
  srp: "sr",
  hrv: "hr",
  slv: "sl",
  slk: "sk",
  cat: "ca",
  glg: "gl",
  eus: "eu",
  msa: "ms",
  may: "ms",
  mya: "my",
  khm: "km",
  lao: "lo",
  nep: "ne",
  sin: "si",
  alb: "sq",
  sqi: "sq",
  mkd: "mk",
  bos: "bs",
  isl: "is",
  ice: "is",
  afr: "af",
  swa: "sw",
  lit: "lt",
  lav: "lv",
  est: "et",
  english: "en",
  hindi: "hi",
  japanese: "ja",
  spanish: "es",
  french: "fr",
  german: "de",
  italian: "it",
  portuguese: "pt",
  russian: "ru",
  arabic: "ar",
  korean: "ko",
  chinese: "zh",
  tamil: "ta",
  telugu: "te",
  bengali: "bn",
  kannada: "kn",
  malayalam: "ml",
  marathi: "mr",
  gujarati: "gu",
  punjabi: "pa",
  urdu: "ur",
  turkish: "tr",
  vietnamese: "vi",
  thai: "th",
  indonesian: "id",
  filipino: "tl",
  polish: "pl",
  dutch: "nl",
  swedish: "sv",
  norwegian: "no",
  danish: "da",
  finnish: "fi",
  czech: "cs",
  hungarian: "hu",
  greek: "el",
  hebrew: "he",
  romanian: "ro",
  bulgarian: "bg",
  ukrainian: "uk",
  serbian: "sr",
  croatian: "hr",
  slovenian: "sl",
  slovak: "sk",
  catalan: "ca",
  galician: "gl",
  basque: "eu",
  malay: "ms",
  burmese: "my",
  khmer: "km",
  nepali: "ne",
  sinhala: "si",
  albanian: "sq",
  macedonian: "mk",
  bosnian: "bs",
  icelandic: "is",
  afrikaans: "af",
  swahili: "sw",
  lithuanian: "lt",
  latvian: "lv",
  estonian: "et",
};

/** Collapses ISO-639-2/B, names and regional tags to a comparable short code ("hi", "ja", "en"), or null when unknown. */
export function normalizeLanguageCode(value?: string | null): string | null {
  const raw = value?.trim().toLowerCase().replace(/_/g, "-");
  if (!raw) return null;
  if (isEnglishLanguage(raw)) return "en";
  const base = raw.split("-")[0];
  if (unknownLanguageCodes.has(base)) return null;
  const alias = languageCodeAliases[base];
  if (alias) return alias;
  if (base.length === 2 && /^[a-z]{2}$/.test(base)) return base;
  return base;
}

export function languagesMatch(first?: string | null, second?: string | null): boolean {
  const a = normalizeLanguageCode(first);
  const b = normalizeLanguageCode(second);
  return !!a && !!b && a === b;
}

/** Human readable name for an audio track; never "Unknown" when the language or label is known. */
export function getAudioTrackDisplayName(track: { language?: string | null; label?: string | null }, unknownLabel: string): string {
  const language = track.language?.trim();
  const label = track.label?.trim();
  if (isEnglishAudioTrack(language, label)) return getPrettyLanguageNameFromLocale("en") ?? "English";
  if (language && isKnownLanguageCode(language)) {
    const pretty = getPrettyLanguageNameFromLocale(language);
    if (pretty) return pretty;
  }
  if (label) return label;
  if (language && isKnownLanguageCode(language)) return language;
  return unknownLabel;
}

/** Picks the best English entry for a requested language: exact tag first
 * ("en"), then a regional variant ("en-US"), then any other English label
 * ("English", "eng").
 */
export function pickEnglishLanguageMatch<T extends { language?: string | null }>(items: T[], language: string): T | undefined {
  if (!isEnglishLanguage(language)) return undefined;
  const english = items.filter((item) => isEnglishLanguage(item.language));
  if (english.length === 0) return undefined;

  const normalized = language.trim().toLowerCase();
  const normalizedTag = (item: T) => (item.language ?? "").trim().toLowerCase().replace(/_/g, "-");
  return (
    english.find((item) => normalizedTag(item) === normalized) ??
    english.find((item) => normalizedTag(item).startsWith(`${normalized}-`)) ??
    english[0]
  );
}

export interface LocaleInfo {
  name: string;
  nativeName?: string;
  code: string;
  isRtl?: boolean;
}

const extraLanguages: Record<string, LocaleInfo> = {
  pirate: {
    code: "pirate",
    name: "Pirate",
    nativeName: "Pirate Tongue",
  },
  minion: {
    code: "minion",
    name: "Minion",
    nativeName: "Minionese",
  },
  tok: {
    code: "tok",
    name: "Toki pona",
    nativeName: "Toki pona",
  },
};

function populateLanguageCode(language: string): string {
  if (language.includes("-")) return language;
  if (language.length !== 2) return language;
  return defaultLanguageCodes.find((v) => v.startsWith(`${language}-`)) ?? language;
}

/**
 * @param locale idk what kinda code this takes, anything in ietf format I guess
 * @returns pretty format for language, null if it no info can be found for language
 */
export function getPrettyLanguageNameFromLocale(locale: string): string | null {
  const tag = getTag(locale, true);
  const lang = tag?.language?.Description?.[0] ?? null;
  if (!lang) return null;

  const region = tag?.region?.Description?.[0] ?? null;
  let regionText = "";
  if (region) regionText = ` (${region})`;

  return `${lang}${regionText}`;
}

/**
 * Sort locale codes by occurrence, rest on alphabetical order
 * @param langCodes list language codes to sort
 * @returns sorted version of inputted list
 */
export function sortLangCodes(langCodes: string[]) {
  const languagesOrder = [...languageOrder].reverse(); // Reverse is necessary, not sure why

  const results = langCodes.sort((a, b) => {
    const langOrderA = languagesOrder.findIndex((v) => a.startsWith(`${v}-`) || a === v);
    const langOrderB = languagesOrder.findIndex((v) => b.startsWith(`${v}-`) || b === v);
    if (langOrderA !== -1 || langOrderB !== -1) return langOrderB - langOrderA;

    return a.localeCompare(b);
  });

  return results;
}

/**
 * Get country code for locale
 * @param locale input locale
 * @returns country code or null
 */
export function getCountryCodeForLocale(locale: string): string | null {
  let output: LanguageObj | null = null as any as LanguageObj;
  const tag = getTag(populateLanguageCode(locale), true);

  if (!tag?.language?.Subtag) return null;
  // this function isn't async, so its guaranteed to work like this
  countryLanguages.getLanguage(tag.language.Subtag, (_err, lang) => {
    if (lang) output = lang;
  });

  if (!output) return null;
  const priority = countryPriority[output.iso639_1.toLowerCase()];
  if (output.countries.length === 0) {
    return priority ?? null;
  }

  if (priority) {
    const prioritizedCountry = output.countries.find((v) => v.code_2.toLowerCase() === priority);
    if (prioritizedCountry) return prioritizedCountry.code_2.toLowerCase();
  }

  // If the language contains a region, check that against the countries and
  // return the region if it matches
  const regionSubtag = tag?.region?.Subtag.toLowerCase();
  if (regionSubtag) {
    const regionCode = output.countries.find((c) => c.code_2.toLowerCase() === regionSubtag || c.code_3.toLowerCase() === regionSubtag);
    if (regionCode) return regionCode.code_2.toLowerCase();
  }
  return output.countries[0].code_2.toLowerCase();
}

/**
 * Get information for a specific local
 * @param locale local code
 * @returns locale object
 */
export function getLocaleInfo(locale: string): LocaleInfo | null {
  const realLocale = populateLanguageCode(locale);
  const extraLang = extraLanguages[realLocale];
  if (extraLang) return extraLang;

  const tag = getTag(realLocale, true);
  if (!tag?.language?.Subtag) return null;

  let output: LanguageObj | null = null as any as LanguageObj;
  // this function isnt async, so its garuanteed to work like this
  countryLanguages.getLanguage(tag.language.Subtag, (_err, lang) => {
    if (lang) output = lang;
  });
  if (!output) return null;

  const extras = [];
  if (tag.region?.Description) extras.push(tag.region.Description[0]);
  if (tag.script?.Description) extras.push(tag.script.Description[0]);
  const extraStringified = extras.map((v) => `(${v})`).join(" ");

  return {
    code: tag.parts.langtag ?? realLocale,
    isRtl: output.direction === "RTL",
    name: output.name[0] + (extraStringified ? ` ${extraStringified}` : ""),
    nativeName: output.nativeName[0] ?? undefined,
  };
}
