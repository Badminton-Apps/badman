import { GameLinkType } from "@badman/utils";
import { Op, Transaction, WhereOptions } from "sequelize";
import { DrawCompetition } from "../models/event/competition/draw-competition.model";
import { EncounterCompetition } from "../models/event/competition/encounter-competition.model";
import { EventCompetition } from "../models/event/competition/event-competition.model";
import { SubEventCompetition } from "../models/event/competition/sub-event-competition.model";
import { EventEntry } from "../models/event/entry.model";
import { Game } from "../models/event/game.model";
import { DrawTournament } from "../models/event/tournament/draw-tournament.model";
import { EventTournament } from "../models/event/tournament/event-tournament.model";
import { SubEventTournament } from "../models/event/tournament/sub-event-tournament.model";

/**
 * What belongs to a competition or tournament (BAD-506): its sub-events, draws, encounters,
 * games and entries. Before soft delete (BAD-475), removing an event deleted all of them, so
 * its games stopped counting for the ranking and its encounters left every list. These models
 * are paranoid so the same holds for a removed event: they are hidden with the event's own
 * "deletedAt", and shown again when the event is restored.
 *
 * Only an event removal hides them. Every other destroy of these records (the sync removing
 * what the federation no longer has, a team withdrawing its entries) stays a hard delete: see
 * forceHardDestroy in hard-destroy.ts.
 */
export type EventTreeEntity = "EventCompetition" | "EventTournament";

export function isEventTreeEntity(entity: string): entity is EventTreeEntity {
  return entity === "EventCompetition" || entity === "EventTournament";
}

interface TreeModel {
  findAll(options: {
    attributes: string[];
    where: WhereOptions;
    paranoid: false;
    transaction: Transaction;
  }): Promise<{ id: string }[]>;
  update(
    values: { deletedAt: Date | null },
    options: {
      where: WhereOptions;
      paranoid?: false;
      hooks: false;
      silent: true;
      transaction: Transaction;
    }
  ): Promise<[affectedCount: number]>;
}

const asTree = (model: unknown) => model as TreeModel;

interface Ids {
  events: string[];
  subEvents: string[];
  draws: string[];
  encounters: string[];
}

/** One step of the tree: the model, and which of its rows belong to the parents (null: none). */
interface Step {
  model: TreeModel;
  where: (ids: Ids) => WhereOptions | null;
}

const ifAny = (ids: string[], where: WhereOptions) => (ids.length > 0 ? where : null);

const entries: Step = {
  model: asTree(EventEntry),
  where: ({ subEvents, draws }) => {
    const parents: WhereOptions[] = [];
    if (subEvents.length > 0) parents.push({ subEventId: subEvents });
    if (draws.length > 0) parents.push({ drawId: draws });
    return parents.length > 0 ? { [Op.or]: parents } : null;
  },
};

/**
 * The rows to change, children first. Each step reaches its rows through the parent ids,
 * whatever the parents' state, so a draw hidden with its event is found through its hidden
 * sub-event.
 */
const STEPS: Record<EventTreeEntity, Step[]> = {
  EventCompetition: [
    {
      model: asTree(Game),
      where: (ids) =>
        ifAny(ids.encounters, { linkType: GameLinkType.COMPETITION, linkId: ids.encounters }),
    },
    {
      model: asTree(EncounterCompetition),
      where: (ids) => ifAny(ids.draws, { drawId: ids.draws }),
    },
    entries,
    {
      model: asTree(DrawCompetition),
      where: (ids) => ifAny(ids.subEvents, { subeventId: ids.subEvents }),
    },
    { model: asTree(SubEventCompetition), where: (ids) => ({ eventId: ids.events }) },
  ],
  EventTournament: [
    {
      model: asTree(Game),
      where: (ids) => ifAny(ids.draws, { linkType: GameLinkType.TOURNAMENT, linkId: ids.draws }),
    },
    entries,
    {
      model: asTree(DrawTournament),
      where: (ids) => ifAny(ids.subEvents, { subeventId: ids.subEvents }),
    },
    { model: asTree(SubEventTournament), where: (ids) => ({ eventId: ids.events }) },
  ],
};

/** The ids of the sub-events, draws and encounters of the events, hidden or not. */
async function treeIds(
  entity: EventTreeEntity,
  events: string[],
  transaction: Transaction
): Promise<Ids> {
  const competition = entity === "EventCompetition";
  const idsOf = async (model: unknown, where: WhereOptions, parents: string[]) => {
    if (parents.length === 0) return [];
    const rows = await asTree(model).findAll({
      attributes: ["id"],
      where,
      paranoid: false,
      transaction,
    });
    return rows.map((row) => row.id);
  };

  const subEvents = await idsOf(
    competition ? SubEventCompetition : SubEventTournament,
    { eventId: events },
    events
  );
  const draws = await idsOf(
    competition ? DrawCompetition : DrawTournament,
    { subeventId: subEvents },
    subEvents
  );
  const encounters = competition ? await idsOf(EncounterCompetition, { drawId: draws }, draws) : [];
  return { events, subEvents, draws, encounters };
}

/**
 * Sets "deletedAt" on the tree. Hiding (`hiddenAt` null): paranoid, the default, limits each
 * update to rows that are not hidden yet. Restoring: only the rows hidden at `hiddenAt`.
 */
async function setDeletedAt(
  entity: EventTreeEntity,
  ids: Ids,
  deletedAt: Date | null,
  hiddenAt: Date | null,
  transaction: Transaction
): Promise<void> {
  for (const step of STEPS[entity]) {
    const where = step.where(ids);
    if (!where) continue;
    await step.model.update(
      { deletedAt },
      {
        where: hiddenAt ? { [Op.and]: [where, { deletedAt: hiddenAt }] } : where,
        ...(hiddenAt ? { paranoid: false as const } : {}),
        hooks: false,
        silent: true,
        transaction,
      }
    );
  }
}

/**
 * Hides the tree of events that were just removed, with the same "deletedAt" as the event
 * (`at`). Rows that are hidden already are left as they are.
 */
export async function softDeleteEventTree(
  entity: EventTreeEntity,
  eventIds: string[],
  at: Date,
  transaction: Transaction
): Promise<void> {
  if (eventIds.length === 0) return;
  const ids = await treeIds(entity, eventIds, transaction);
  await setDeletedAt(entity, ids, at, null, transaction);
}

/**
 * Shows the tree of a removed event again: the rows hidden at the same moment as the event.
 * Runs before the event itself is restored, while the event still has its "deletedAt".
 */
export async function restoreEventTree(
  entity: EventTreeEntity,
  eventId: string,
  transaction: Transaction
): Promise<void> {
  const model = (entity === "EventCompetition" ? EventCompetition : EventTournament) as unknown as {
    findByPk(
      id: string,
      options: { attributes: string[]; paranoid: false; transaction: Transaction }
    ): Promise<{ deletedAt?: Date | null } | null>;
  };
  const event = await model.findByPk(eventId, {
    attributes: ["id", "deletedAt"],
    paranoid: false,
    transaction,
  });
  if (!event?.deletedAt) return;
  const ids = await treeIds(entity, [eventId], transaction);
  await setDeletedAt(entity, ids, null, event.deletedAt, transaction);
}
