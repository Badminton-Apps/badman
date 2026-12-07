import { EncounterCompetition } from "@badman/backend-database";
import { GraphQLError } from "graphql";
import { ErrorCode } from "../../../utils/error-codes";

// BV competition rules (C320 art. 62): the game leader enters and may correct the result
// until 36 hours after the encounter's planned start; after that only the sports commission.
const RESULT_EDIT_WINDOW_HOURS = 36;

export function resultEditDeadline(date: Date | undefined | null): Date | null {
  if (!date) return null;
  return new Date(new Date(date).getTime() + RESULT_EDIT_WINDOW_HOURS * 60 * 60 * 1000);
}

export function assertResultEditWindowOpen(
  encounter: Pick<EncounterCompetition, "id" | "date">,
  now: Date = new Date()
): void {
  const deadline = resultEditDeadline(encounter.date);
  if (!deadline || now <= deadline) return;

  throw new GraphQLError(
    `The result of encounter ${encounter.id} can only be changed by the sports commission since ${deadline.toISOString()}`,
    {
      extensions: {
        code: ErrorCode.RESULT_EDIT_WINDOW_CLOSED,
        encounterId: encounter.id,
        deadline: deadline.toISOString(),
      },
    }
  );
}

// The game leader may also save line-ups and temporary captains, but only from the planned
// start (inclusive) until the encounter is marked finished, and never after the result edit
// deadline. Badminton Vlaanderen: after the encounter, line-up errors are corrected by the
// federation only (changing names afterwards would open the door to fraud).
export function assertGameLeaderWindowOpen(
  encounter: Pick<EncounterCompetition, "id" | "date" | "finished">,
  now: Date = new Date()
): void {
  // Without a planned start the encounter cannot have started, so this right never opens.
  const startsAt = encounter.date ? new Date(encounter.date) : null;
  if (!startsAt || now < startsAt) {
    throw new GraphQLError(
      startsAt
        ? `Encounter ${encounter.id} has not started yet, it starts at ${startsAt.toISOString()}`
        : `Encounter ${encounter.id} has no planned start yet`,
      {
        extensions: {
          code: ErrorCode.ENCOUNTER_NOT_STARTED,
          encounterId: encounter.id,
          startsAt: startsAt?.toISOString() ?? null,
        },
      }
    );
  }

  if (encounter.finished) {
    throw new GraphQLError(
      `Encounter ${encounter.id} is finished; its line-ups can only be corrected by the federation`,
      {
        extensions: {
          code: ErrorCode.ENCOUNTER_FINISHED,
          encounterId: encounter.id,
        },
      }
    );
  }

  assertResultEditWindowOpen(encounter, now);
}
