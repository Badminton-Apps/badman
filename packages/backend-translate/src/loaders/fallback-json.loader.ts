import { I18nJsonLoader, I18nTranslation } from "nestjs-i18n";

/**
 * Languages whose missing texts are filled from another language, key by key.
 *
 * French is far from complete; a missing French text shows in English rather
 * than as a raw key (BAD-507). Other languages keep the module's global
 * fallback (nl_BE), which nestjs-i18n applies per translate call.
 */
export const LANGUAGE_FALLBACKS: Readonly<Record<string, string>> = { fr_BE: "en" };

type Tree = { [key: string]: unknown };

function isTree(value: unknown): value is Tree {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `base` with `own` laid over it: `own` wins wherever it has a value. */
function overlay(base: unknown, own: unknown): unknown {
  if (own === undefined) return structuredClone(base);
  if (!isTree(base) || !isTree(own)) return structuredClone(own);
  const result: Tree = {};
  for (const key of new Set([...Object.keys(base), ...Object.keys(own)])) {
    result[key] = overlay(base[key], own[key]);
  }
  return result;
}

/**
 * Fill each language in `fallbacks` with the texts of its fallback language
 * that it lacks. Returns a new object; the input is not changed.
 */
export function withLanguageFallbacks(
  translations: Readonly<Record<string, unknown>>,
  fallbacks: Readonly<Record<string, string>>
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...translations };
  for (const [language, fallback] of Object.entries(fallbacks)) {
    if (translations[language] === undefined || translations[fallback] === undefined) continue;
    result[language] = overlay(translations[fallback], translations[language]);
  }
  return result;
}

/**
 * The JSON loader with per-language fallbacks applied at load time, so both
 * `translate()` and `getTranslations()` (the endpoint the frontend pulls its
 * texts from) see the filled-in language.
 */
export class FallbackJsonLoader extends I18nJsonLoader {
  protected override async parseTranslations(): Promise<I18nTranslation> {
    const translations = await super.parseTranslations();
    return withLanguageFallbacks(translations, LANGUAGE_FALLBACKS) as I18nTranslation;
  }
}
