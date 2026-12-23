import { Test } from "@nestjs/testing";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "fs";
import { I18nModule, I18nService } from "nestjs-i18n";
import { tmpdir } from "os";
import { join } from "path";
import { FallbackJsonLoader, withLanguageFallbacks } from "./fallback-json.loader";

const texts = {
  en: {
    all: {
      both: "English both",
      onlyEn: "English only",
      emptyFr: "English for empty",
      nullFr: "English for null",
      nested: { a: "English a", b: "English b" },
      players: { one: "{count} player", other: "{count} players" },
      enPlural: { one: "one game", other: "{count} games" },
    },
  },
  fr_BE: {
    all: {
      both: "Français both",
      onlyFr: "Seulement français",
      emptyFr: "",
      nullFr: null,
      nested: { a: "Français a" },
      players: { other: "{count} joueurs" },
    },
  },
  nl_BE: { all: { both: "Nederlands both", onlyNl: "Alleen Nederlands" } },
};

function writeAssets(): string {
  const dir = mkdtempSync(join(tmpdir(), "badman-i18n-"));
  for (const [lang, data] of Object.entries(texts)) {
    mkdirSync(join(dir, lang));
    writeFileSync(join(dir, lang, "all.json"), JSON.stringify(data.all));
  }
  return dir;
}

describe("withLanguageFallbacks (BAD-507)", () => {
  it("fills the keys French misses with English and keeps French where it exists", () => {
    const result = withLanguageFallbacks(texts, { fr_BE: "en" });

    expect(result["fr_BE"]).toEqual({
      all: {
        both: "Français both",
        onlyEn: "English only",
        onlyFr: "Seulement français",
        emptyFr: "English for empty",
        nullFr: "English for null",
        nested: { a: "Français a", b: "English b" },
        players: { other: "{count} joueurs" },
        enPlural: { one: "one game", other: "{count} games" },
      },
    });
  });

  it("fills empty and null French texts from English", () => {
    const fr = withLanguageFallbacks(texts, { fr_BE: "en" })["fr_BE"] as {
      all: Record<string, unknown>;
    };
    expect(fr.all["emptyFr"]).toBe("English for empty");
    expect(fr.all["nullFr"]).toBe("English for null");
  });

  it("keeps a French-only text", () => {
    const fr = withLanguageFallbacks(texts, { fr_BE: "en" })["fr_BE"] as {
      all: Record<string, unknown>;
    };
    expect(fr.all["onlyFr"]).toBe("Seulement français");
  });

  it("takes a plural object whole from French, never mixed with English", () => {
    const fr = withLanguageFallbacks(texts, { fr_BE: "en" })["fr_BE"] as {
      all: Record<string, unknown>;
    };
    expect(fr.all["players"]).toEqual({ other: "{count} joueurs" });
  });

  it("leaves English and Dutch untouched", () => {
    const result = withLanguageFallbacks(texts, { fr_BE: "en" });

    expect(result["en"]).toEqual(texts.en);
    expect(result["nl_BE"]).toEqual(texts.nl_BE);
  });

  it("does not change its input", () => {
    const copy = JSON.parse(JSON.stringify(texts));
    withLanguageFallbacks(texts, { fr_BE: "en" });
    expect(texts).toEqual(copy);
  });
});

describe("FallbackJsonLoader in the i18n module (BAD-507)", () => {
  let dir: string;
  let i18n: I18nService;

  beforeAll(async () => {
    dir = writeAssets();
    const moduleRef = await Test.createTestingModule({
      imports: [
        I18nModule.forRoot({
          fallbackLanguage: "nl_BE",
          loader: FallbackJsonLoader,
          loaderOptions: { path: dir, watch: false },
          logging: false,
        }),
      ],
    }).compile();
    i18n = moduleRef.get(I18nService);
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("a text missing in French comes back in English", () => {
    expect(i18n.translate("all.onlyEn", { lang: "fr_BE" })).toBe("English only");
    expect(i18n.translate("all.nested.b", { lang: "fr_BE" })).toBe("English b");
  });

  it("an empty French text comes back in English", () => {
    expect(i18n.translate("all.emptyFr", { lang: "fr_BE" })).toBe("English for empty");
  });

  it("a French-only text comes back in French", () => {
    expect(i18n.translate("all.onlyFr", { lang: "fr_BE" })).toBe("Seulement français");
  });

  it("a text present in French comes back in French", () => {
    expect(i18n.translate("all.both", { lang: "fr_BE" })).toBe("Français both");
  });

  it("the translations the frontend pulls for French include the English fallbacks", () => {
    const fr = i18n.getTranslations()["fr_BE"] as Record<string, Record<string, unknown>>;
    expect(fr["all"]["onlyEn"]).toBe("English only");
  });

  it("English still falls back to Dutch, as before", () => {
    expect(i18n.translate("all.onlyNl", { lang: "en" })).toBe("Alleen Nederlands");
    expect(
      (i18n.getTranslations()["en"] as Record<string, Record<string, unknown>>)["all"]["onlyNl"]
    ).toBeUndefined();
  });
});
