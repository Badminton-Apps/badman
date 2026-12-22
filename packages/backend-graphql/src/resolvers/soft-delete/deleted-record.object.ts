import { Field, ID, Int, ObjectType, registerEnumType } from "@nestjs/graphql";

/** The record types that are soft deleted (BAD-475). */
export enum DeletedRecordEntity {
  CLUB = "Club",
  PLAYER = "Player",
  TEAM = "Team",
  LOCATION = "Location",
  EVENT_COMPETITION = "EventCompetition",
  EVENT_TOURNAMENT = "EventTournament",
}

registerEnumType(DeletedRecordEntity, { name: "DeletedRecordEntity" });

/** One deleted record, as `deletedRecords` lists it for a global admin. */
@ObjectType("DeletedRecord")
export class DeletedRecord {
  @Field(() => DeletedRecordEntity)
  entity!: DeletedRecordEntity;

  @Field(() => ID)
  id!: string;

  /** The record's name: a player's full name, a team's or event's name. */
  @Field(() => String, { nullable: true })
  name?: string | null;

  /** The member id, club number or season that tells records with the same name apart. */
  @Field(() => String, { nullable: true })
  detail?: string | null;

  @Field(() => Date)
  deletedAt!: Date;

  /** The player who deleted it; empty when that is unknown. */
  @Field(() => ID, { nullable: true })
  deletedById?: string | null;
}

@ObjectType("PagedDeletedRecord")
export class PagedDeletedRecord {
  @Field(() => Int)
  count!: number;

  @Field(() => [DeletedRecord])
  rows!: DeletedRecord[];
}
