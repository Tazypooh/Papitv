import i18n from "i18next";
import { initReactI18next } from "react-i18next";

import { locales } from "@/assets/languages";
import { getLocaleInfo } from "@/utils/language";

// Languages
const langCodes = Object.keys(locales);
const resources = Object.fromEntries(
  Object.entries(locales).map(([code, translation]) => {
    const localized = translation as typeof locales.en;
    const localizedGlobal = localized.global ?? locales.en.global;
    return [
      code,
      {
        translation: {
          ...localized,
          global: {
            ...localizedGlobal,
            name: "Papi TV",
            pages: {
              ...localizedGlobal.pages,
              pagetitle: "{{title}} - Papi TV",
            },
          },
        },
      },
    ];
  }),
);
i18n.use(initReactI18next).init({
  fallbackLng: "en",
  resources,
  interpolation: {
    escapeValue: false, // not needed for react as it escapes by default
  },
});

export const appLanguageOptions = langCodes.map((lang) => {
  const langObj = getLocaleInfo(lang);
  if (!langObj) throw new Error(`Language with code ${lang} cannot be found in database`);
  return langObj;
});

export default i18n;
