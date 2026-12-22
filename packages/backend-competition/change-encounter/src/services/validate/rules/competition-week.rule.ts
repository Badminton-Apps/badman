import {
  isoWeek,
  LevelType,
  WeekCompetition,
  weekCompetition,
  weekCompetitionOfEventType,
} from "@badman/utils";
import {
  EncounterValidationData,
  EncounterValidationError,
  EncounterValidationOutput,
} from "../../../models";
import { Rule } from "./_rule.base";

export type CompetitionWeekRuleParams = {
  encounterId: string;
  date: Date;
  /** The ISO week of the suggested date, Brussels calendar */
  week: number;
  /** The competition that plays in that week */
  weekCompetition: WeekCompetition;
  /** The competition the encounter belongs to */
  encounterCompetition: WeekCompetition;
};

/** The event levels of the Flemish competition, which C320 art. 26§6 is about. */
const FLEMISH_LEVELS: (LevelType | null | undefined)[] = [LevelType.PROV, LevelType.LIGA];

/**
 * Warns when a proposed date falls in a week of the other competition: the
 * mixed competition and the men's and women's competition play in alternating
 * ISO weeks (C320 art. 26§6, `weekCompetition`).
 *
 * A warning, not an error: Badminton Vlaanderen (S5-V7) lets clubs move an
 * encounter to a week of the other competition, but wants them informed,
 * since a player may already have an encounter of the other competition that
 * week. That holds both ways (S5-V17). Only proposed dates are checked, not the
 * encounter's current date.
 *
 * The split is for the Flemish competition, so only provincial and league
 * events are checked. National events (whose sub-events the sync stores as MX)
 * and events without a level, such as youth and recreational competitions,
 * are skipped.
 */
export class CompetitionWeekRule extends Rule {
  static override readonly description = "all.rules.change-encounter.competition-week";

  async validate(changeEncounter: EncounterValidationData): Promise<EncounterValidationOutput> {
    const errors = [] as EncounterValidationError<CompetitionWeekRuleParams>[];
    const warnings = [] as EncounterValidationError<CompetitionWeekRuleParams>[];
    const { encounter, suggestedDates, draw, season } = changeEncounter;

    const level = draw?.subEventCompetition?.eventCompetition?.type;
    const encounterCompetition = FLEMISH_LEVELS.includes(level)
      ? weekCompetitionOfEventType(draw?.subEventCompetition?.eventType)
      : null;
    if (!encounterCompetition) {
      return { valid: true, errors, warnings };
    }

    for (const suggestedDate of suggestedDates ?? []) {
      const date = new Date(suggestedDate.date);
      const competition = weekCompetition(season, date);
      if (competition === encounterCompetition) {
        continue;
      }

      warnings.push({
        message:
          competition === "mixed"
            ? "all.competition.change-encounter.errors.mixed-week"
            : "all.competition.change-encounter.errors.men-women-week",
        params: {
          encounterId: encounter.id,
          date: suggestedDate.date,
          week: isoWeek(date).week,
          weekCompetition: competition,
          encounterCompetition,
        },
      });
    }

    return { valid: true, errors, warnings };
  }
}
