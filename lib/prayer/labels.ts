import type { CalculationMethodKey } from "@/lib/prayer/times";
import type { UIStringKey } from "@/lib/i18n/strings";

export const CALCULATION_METHOD_LABEL_KEYS: Readonly<Record<CalculationMethodKey, UIStringKey>> = {
  MuslimWorldLeague: "notifMethodMuslimWorldLeague",
  Egyptian: "notifMethodEgyptian",
  Karachi: "notifMethodKarachi",
  UmmAlQura: "notifMethodUmmAlQura",
  Dubai: "notifMethodDubai",
  MoonsightingCommittee: "notifMethodMoonsightingCommittee",
  NorthAmerica: "notifMethodNorthAmerica",
  Kuwait: "notifMethodKuwait",
  Qatar: "notifMethodQatar",
  Singapore: "notifMethodSingapore",
  Tehran: "notifMethodTehran",
  Turkey: "notifMethodTurkey",
};
