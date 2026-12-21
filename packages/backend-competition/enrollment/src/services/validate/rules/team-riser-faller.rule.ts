import { SubEventCompetition } from "@badman/backend-database";
import { DivisionPosition, divisionsMoved, LevelType } from "@badman/utils";
import { EnrollmentValidationData, EnrollmentValidationError, RuleResult } from "../../../models";
import { Rule, SubmitBehaviour } from "./_rule.base";

/** What the rule needs of a sub-event: its competition, level and kind of team. */
type DivisionLike = Partial<{
  eventId: string;
  eventType: string;
  level: number | null;
  eventCompetition: Partial<{ type: LevelType }> | null;
}>;

/**
 * A team that rose last season enrolls exactly one division higher, a team
 * that fell exactly one division lower (C320 art. 31§2-§3). Between
 * competitions that is from 1e provinciale to the lowest Liga division and
 * back. Badminton Vlaanderen confirmed a team never moves more than one
 * division (BAD-403, S2-V12). There is no division below the lowest one, so a
 * faller there is not checked (S2-V11: the lowest division has no fallers).
 * A move to or from a division without a level or competition type (national,
 * untyped events), or between kinds of team, is not checked. Levels count as
 * divisions: a competition is assumed to have no gaps in its levels.
 */
export class TeamRiserFallerRule extends Rule {
  /**
   * Warns: the commission may still place a team in another division
   * (art. 25§2).
   */
  readonly onSubmit: SubmitBehaviour = "warn";

  async validate(enrollment: EnrollmentValidationData) {
    const results = [] as RuleResult[];

    // Every team gets a result; only a team that rose or fell is checked.
    const moving = enrollment.teams.filter(({ team, previousSeasonTeam, subEvent }) => {
      const standing = previousSeasonTeam?.entry?.standing;
      const checked =
        subEvent &&
        previousSeasonTeam?.entry?.subEventCompetition &&
        (standing?.riser || standing?.faller);
      if (team?.id && !checked) {
        results.push({ teamId: team.id, errors: [], valid: true });
      }
      return team?.id && checked;
    });
    if (moving.length === 0) {
      return results;
    }

    const lowestLevels = await this.lowestLevels(
      moving.flatMap(({ subEvent, previousSeasonTeam }) => [
        subEvent as DivisionLike,
        previousSeasonTeam?.entry?.subEventCompetition as DivisionLike,
      ])
    );
    const position = (division: DivisionLike): DivisionPosition | null => {
      const type = division.eventCompetition?.type;
      const lowestLevel = lowestLevels.get(`${division.eventId}:${division.eventType}`);
      if (!type || !division.level || !lowestLevel) return null;
      return { type, level: division.level, lowestLevel };
    };

    for (const { team, previousSeasonTeam, subEvent } of moving) {
      const standing = previousSeasonTeam?.entry?.standing;
      const previous = previousSeasonTeam?.entry?.subEventCompetition as DivisionLike;
      const from = position(previous);
      const to = position(subEvent as DivisionLike);
      // A team that changed its kind (for example mixed to men) does not
      // move between divisions of one ladder.
      const sameKind = previous?.eventType === (subEvent as DivisionLike)?.eventType;
      if (!team?.id) continue;
      if (!from || !to || !sameKind) {
        results.push({ teamId: team.id, errors: [], valid: true });
        continue;
      }

      const errors = [] as EnrollmentValidationError[];
      const moved = divisionsMoved(from, to);
      if (standing?.riser) {
        if (moved !== 1) {
          errors.push({
            message: "all.v1.entryTeamDrawer.validation.errors.riser",
            params: { team },
          });
        }
      } else if (standing?.faller) {
        const lowestDivision = from.type === LevelType.PROV && from.level >= from.lowestLevel;
        if (!lowestDivision && moved !== -1) {
          errors.push({
            message: "all.v1.entryTeamDrawer.validation.errors.faller",
            params: { team },
          });
        }
      }

      results.push({
        teamId: team.id,
        errors,
        valid: errors.length === 0,
      });
    }

    return results;
  }

  /**
   * The level of the lowest division per competition and kind of team, keyed
   * `eventId:eventType`, for the competitions of `divisions`.
   */
  private async lowestLevels(divisions: DivisionLike[]): Promise<Map<string, number>> {
    const eventIds = [...new Set(divisions.map((d) => d?.eventId).filter((id) => !!id))];
    const subEvents = await SubEventCompetition.findAll({
      attributes: ["id", "eventId", "eventType", "level"],
      where: { eventId: eventIds as string[] },
    });
    const lowest = new Map<string, number>();
    for (const s of subEvents) {
      if (!s.level) continue;
      const key = `${s.eventId}:${s.eventType}`;
      lowest.set(key, Math.max(lowest.get(key) ?? 0, s.level));
    }
    return lowest;
  }
}
