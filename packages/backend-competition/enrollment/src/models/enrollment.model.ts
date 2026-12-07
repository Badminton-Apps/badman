import {
  Club,
  EntryCompetitionPlayer,
  PlayerUpdateInput,
  RankingSystem,
  SubEventCompetition,
  Team,
} from "@badman/backend-database";
import {
  Field,
  ID,
  InputType,
  Int,
  ObjectType,
  OmitType,
  PartialType,
  PickType,
} from "@nestjs/graphql";
import { EnrollmentValidationError } from "./error.model";

@InputType()
export class EnrollmentInput {
  @Field(() => [EnrollmentInputTeam], { nullable: true })
  teams?: EnrollmentInputTeam[];

  @Field(() => ID, { nullable: true })
  systemId?: string;

  @Field(() => ID, { nullable: true })
  clubId?: string;

  @Field(() => Int, { nullable: true })
  season?: number;

  @Field(() => [ID], {
    nullable: true,
    description:
      "Ignored. Only the loans on Badminton Vlaanderen's list count for the membership check (BAD-400).",
  })
  loans?: string[];

  @Field(() => [ID], {
    nullable: true,
    description:
      "Ignored. Only the transfers on Badminton Vlaanderen's list count for the membership check (BAD-400).",
  })
  transfers?: string[];
}

@InputType()
export class EnrollmentInputTeam extends PartialType(
  PickType(Team, ["id", "name", "type", "link", "teamNumber"] as const),
  InputType
) {
  @Field(() => [ID], { nullable: true })
  basePlayers?: string[];

  @Field(() => [ID], { nullable: true })
  players?: string[];

  @Field(() => [ID], { nullable: true })
  backupPlayers?: string[];

  @Field(() => ID, { nullable: true })
  subEventId?: string;

  @Field(() => [ID], { nullable: true })
  exceptions?: string[];
}

@ObjectType()
export class EnrollmentOutput {
  @Field(() => [TeamEnrollmentOutput], { nullable: true })
  teams?: TeamEnrollmentOutput[];
}

@ObjectType()
export class PlayerRankingType extends PartialType(
  OmitType(PlayerUpdateInput, ["sub", "permissions"] as const),
  ObjectType
) {
  @Field(() => Number)
  single?: number;

  @Field(() => Number)
  double?: number;

  @Field(() => Number)
  mix?: number;
}

// Team outut info
@ObjectType()
export class TeamEnrollmentOutput {
  @Field(() => ID)
  id!: string;

  @Field(() => ID, { nullable: true })
  linkId?: string;

  @Field(() => Int, { nullable: true })
  teamIndex?: number;

  @Field(() => Int, { nullable: true })
  baseIndex?: number;

  @Field(() => Boolean)
  isNewTeam?: boolean;

  @Field(() => Boolean)
  possibleOldTeam?: boolean;

  @Field(() => Int, { nullable: true })
  maxLevel?: number;

  @Field(() => Int, { nullable: true })
  minBaseIndex?: number;

  @Field(() => Int, { nullable: true })
  maxBaseIndex?: number;

  @Field(() => Boolean, {
    nullable: true,
    description:
      "The division limits do not apply: the team was promoted or relegated last season (C320 art. 25§5, BAD-402). Clients show a lock instead of a limit error.",
  })
  divisionLimitsExempt?: boolean;

  @Field(() => [EnrollmentValidationError], { nullable: "itemsAndList" })
  errors?: EnrollmentValidationError[];

  @Field(() => [EnrollmentValidationError], { nullable: "itemsAndList" })
  warnings?: EnrollmentValidationError[];

  @Field(() => Boolean)
  valid?: boolean;
}

export type RuleResult = {
  teamId: string;
  warnings?: EnrollmentValidationError[];
  errors?: EnrollmentValidationError[];
  valid: boolean;
};

//  validation data
export class EnrollmentValidationData {
  club!: Club;
  teams!: EnrollmentValidationTeam[];
  season!: number;
}

export class EnrollmentValidationTeam {
  team?: Partial<Team>;
  previousSeasonTeam?: Partial<Team>;
  possibleOldTeamTeam?: Partial<Team>;

  isNewTeam?: boolean;
  possibleOldTeam?: boolean;

  teamIndex?: number;
  teamPlayers?: EntryCompetitionPlayer[];
  backupPlayers?: EntryCompetitionPlayer[];

  baseIndex?: number;
  basePlayers?: EntryCompetitionPlayer[];

  subEvent?: SubEventCompetition;
  system?: RankingSystem;
}
