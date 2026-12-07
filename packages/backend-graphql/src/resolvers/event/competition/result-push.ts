import { EncounterCompetition } from "@badman/backend-database";
import { requestEnterScores } from "@badman/backend-queue";
import { Logger } from "@nestjs/common";
import { Queue } from "bull";

/** A finished, entered result that toernooi.nl does not have yet. */
export function awaitsResultPush(
  encounter: Pick<EncounterCompetition, "finished" | "enteredOn" | "scoresSyncedAt">
): boolean {
  return (
    encounter.finished === true && encounter.enteredOn != null && encounter.scoresSyncedAt == null
  );
}

/**
 * Requests the toernooi.nl push after a user changed the result. Call it after the commit:
 * a queue failure is logged, not thrown, and the RetryFailedEncounterSync cron requests it later.
 */
export async function requestResultPush(
  queue: Queue,
  encounter: Pick<EncounterCompetition, "id" | "visualCode">,
  logger: Logger
): Promise<void> {
  const label = `encounter ${encounter.visualCode} (${encounter.id})`;
  try {
    // A user just changed the result, so a push that failed on its data may be tried again.
    const request = await requestEnterScores(queue, encounter.id, {
      dataChangedAt: new Date(),
    });
    if (request.outcome === "skipped") {
      logger.log(`EnterScores not requested for ${label} — ${request.reason}`);
    } else {
      logger.log(`EnterScores ${request.outcome} for ${label}`);
    }
  } catch (error) {
    logger.error(`Requesting EnterScores for ${label} failed`, error);
  }
}
