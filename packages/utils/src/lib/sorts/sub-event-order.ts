import { LevelType } from "../enums";

const typeOrder = {
  NATIONAL: 1,
  LIGA: 2,
  PROV: 3,
} as const;

type SubEventSortInput = Partial<{
  eventCompetition: Partial<{
    type: LevelType;
  }>;
  level: number;
}>;

/**
 * Whether the division of `subEvent1` is higher ("better"), the same or lower
 * than that of `subEvent2`, with national, Liga and provincial competition as
 * one ladder (C320 art. 22§3). Between competitions the competition decides,
 * so a national division without a level (BAD-404) is above every Liga and
 * provincial one. Within a competition the level decides (1 is the highest).
 * Divisions it cannot compare (no competition type, or no level within one
 * competition) are "same".
 */
export const isFirstHigher = (subEvent1?: SubEventSortInput, subEvent2?: SubEventSortInput) => {
  const type1 = subEvent1?.eventCompetition?.type;
  const type2 = subEvent2?.eventCompetition?.type;
  if (!type1 || !type2) {
    return "same";
  }

  if (type1 !== type2) {
    return typeOrder[type1] < typeOrder[type2] ? "better" : "lower";
  }

  if (!subEvent1?.level || !subEvent2?.level || subEvent1.level === subEvent2.level) {
    return "same";
  }

  return subEvent1.level < subEvent2.level ? "better" : "lower";
};

export const sortSubEventOrder = (a: SubEventSortInput, b: SubEventSortInput) => {
  // returns better, same or lower
  const order = isFirstHigher(a, b);
  if (order === "better") {
    return -1;
  } else if (order === "same") {
    return 0;
  }
  return 1;
};

export const levelTypeSort = (a: LevelType, b: LevelType) => {
  if (typeOrder[a] < typeOrder[b]) {
    return -1;
  } else if (typeOrder[a] === typeOrder[b]) {
    return 0;
  }
  return 1;
};
