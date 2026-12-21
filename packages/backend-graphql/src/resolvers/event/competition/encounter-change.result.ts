import { EncounterChange, EncounterCompetition } from "@badman/backend-database";
import { EncounterValidationError } from "@badman/backend-change-encounter";
import { Field, ObjectType } from "@nestjs/graphql";

/**
 * Proposing, accepting and confirming a date return the warnings of the
 * change-encounter rules, such as both encounters against the same club in one
 * half or a start outside the hours. A warning does not stop the move (BAD-463).
 */
@ObjectType()
export class ProposeEncounterChangeDatesResult {
  @Field(() => EncounterChange)
  encounterChange!: EncounterChange;

  @Field(() => [EncounterValidationError])
  warnings!: EncounterValidationError<unknown>[];
}

@ObjectType()
export class TriageEncounterChangeResult {
  @Field(() => EncounterChange)
  encounterChange!: EncounterChange;

  @Field(() => [EncounterValidationError])
  warnings!: EncounterValidationError<unknown>[];
}

@ObjectType()
export class FinalizeEncounterChangeResult {
  @Field(() => EncounterCompetition)
  encounter!: EncounterCompetition;

  @Field(() => EncounterChange)
  encounterChange!: EncounterChange;

  @Field(() => [EncounterValidationError])
  warnings!: EncounterValidationError<unknown>[];
}
