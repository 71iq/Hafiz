export type TafsirSourceId =
  | "muyassar"
  | "zilal"
  | "tahrir-tanwir"
  | "qurtubi"
  | "kashshaf"
  | "alusi"
  | "nazam-durar"
  | "razi"
  | "al-bahr-al-madid"
  | "jalalayn"
  | "jalalayn-en";

type TafsirImportKind = "muyassar" | "zilal" | "surahRows";

export type TafsirSourceConfig = {
  id: TafsirSourceId;
  labelKey: string;
  descriptionKey: string;
  importKind: TafsirImportKind;
  progressDetail: string;
  expectedRows?: number;
};

export const DEFAULT_TAFSIR_SOURCE: TafsirSourceId = "muyassar";

export const BUNDLED_TAFSIR_SOURCE_IDS: readonly TafsirSourceId[] = ["muyassar", "zilal"];

function tafsirSource(
  id: TafsirSourceId,
  labelKey: string,
  progressDetail: string,
  opts?: { importKind?: TafsirImportKind; expectedRows?: number },
): TafsirSourceConfig {
  const source: TafsirSourceConfig = {
    id,
    labelKey,
    descriptionKey: `${labelKey}Desc`,
    importKind: opts?.importKind ?? "surahRows",
    progressDetail,
  };
  if (opts?.expectedRows !== undefined) source.expectedRows = opts.expectedRows;
  return source;
}

export const TAFSIR_SOURCES: TafsirSourceConfig[] = [
  tafsirSource("muyassar", "tafseerMuyassar", "Al-Muyassar (114 files)", { importKind: "muyassar" }),
  tafsirSource("zilal", "tafseerZilal", "Fi Zilal al-Quran", { importKind: "zilal" }),
  tafsirSource("tahrir-tanwir", "tafseerTahrirTanwir", "Al-Tahrir wa al-Tanwir"),
  tafsirSource("qurtubi", "tafseerQurtubi", "Tafsir Al Qurtubi", { expectedRows: 6234 }),
  tafsirSource("kashshaf", "tafseerKashshaf", "Al-Kashshaf Al-Zamakhshari"),
  tafsirSource("alusi", "tafseerAlusi", "Tafsir Al-Alusi"),
  tafsirSource("nazam-durar", "tafseerNazamDurar", "Nazam Al-Durar Al-Biqa'i"),
  tafsirSource("razi", "tafseerRazi", "Tafsir Al-Razi"),
  tafsirSource("al-bahr-al-madid", "tafseerAlBahrAlMadid", "Al-Bahr Al-Madid", { expectedRows: 5843 }),
  tafsirSource("jalalayn", "tafseerJalalayn", "Tafsir Jalalayn", { expectedRows: 6010 }),
  tafsirSource("jalalayn-en", "tafseerJalalaynEn", "Tafsir Al Jalalayn - English"),
];

export const AVAILABLE_TAFSIR_SOURCES = TAFSIR_SOURCES;

export function isBundledTafsirSourceId(value: TafsirSourceId): boolean {
  return BUNDLED_TAFSIR_SOURCE_IDS.includes(value);
}

export function isAvailableTafsirSourceId(value: string | null | undefined): value is TafsirSourceId {
  return AVAILABLE_TAFSIR_SOURCES.some((source) => source.id === value);
}
