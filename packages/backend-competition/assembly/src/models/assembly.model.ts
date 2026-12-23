import {
  Club,
  ClubPlayerMembership,
  DrawCompetition,
  EncounterCompetition,
  EntryCompetitionPlayer,
  EventCompetition,
  MetaEntry,
  Player,
  PlayerRankingType,
  RankingSystem,
  SubEventCompetition,
  Team,
} from "@badman/backend-database";
import { CalendarDate, DisciplineLevels, SubEventTypeEnum } from "@badman/utils";
import { Field, ID, InputType, Int, ObjectType } from "@nestjs/graphql";
import { AssemblyValidationError } from "./error.model";

@InputType()
export class AssemblyInput {
  @Field(() => ID, { nullable: true })
  encounterId!: string;

  @Field(() => ID)
  teamId!: string;

  @Field(() => ID, { nullable: true })
  systemId?: string;

  @Field(() => ID, { nullable: true })
  captainId?: string;

  @Field(() => ID, { nullable: true })
  single1?: string;

  @Field(() => ID, { nullable: true })
  single2?: string;

  @Field(() => ID, { nullable: true })
  single3?: string;

  @Field(() => ID, { nullable: true })
  single4?: string;

  @Field(() => [ID], { nullable: "itemsAndList" })
  double1?: string[];

  @Field(() => [ID], { nullable: "itemsAndList" })
  double2?: string[];

  @Field(() => [ID], { nullable: "itemsAndList" })
  double3?: string[];

  @Field(() => [ID], { nullable: "itemsAndList" })
  double4?: string[];

  @Field(() => [ID], { nullable: "itemsAndList" })
  subtitudes?: string[];

  @Field(() => String, { nullable: true })
  description?: string;

  @Field(() => Boolean, { nullable: true })
  isComplete?: boolean;
}

@ObjectType()
export class AssemblyOutput {
  @Field(() => [AssemblyValidationError], { nullable: "itemsAndList" })
  errors?: AssemblyValidationError<unknown>[];

  @Field(() => [AssemblyValidationError], { nullable: "itemsAndList" })
  warnings?: AssemblyValidationError<unknown>[];

  @Field(() => Boolean, { nullable: true })
  valid!: boolean;

  /**
   * True when an error comes from a rule that blocks saving for this club: `createAssembly`
   * then refuses the line-up before the start (BAD-452). `valid` stays false for any error.
   */
  @Field(() => Boolean, { nullable: true })
  blocked?: boolean;

  @Field(() => [String], { nullable: "itemsAndList" })
  validators?: string[];

  @Field(() => Int, { nullable: true })
  baseTeamIndex?: number;

  @Field(() => Int, { nullable: true })
  titularsIndex?: number;

  @Field(() => [PlayerRankingType], { nullable: "itemsAndList" })
  baseTeamPlayers?: PlayerRankingType[];

  @Field(() => [PlayerRankingType], { nullable: "itemsAndList" })
  titularsPlayers?: PlayerRankingType[];

  systemId?: string;
  titularsPlayerData?: Player[];
  basePlayersData?: EntryCompetitionPlayer[];
}

export class AssemblyValidationData {
  type?: SubEventTypeEnum;
  meta?: MetaEntry;
  otherMeta?: MetaEntry[];
  team?: Team;
  /** The team's club (id and name). */
  club?: Club;

  teamIndex?: number;
  teamPlayers?: Player[];

  encounter?: EncounterCompetition;
  draw?: DrawCompetition;
  subEvent?: SubEventCompetition;
  event?: EventCompetition;

  single1?: Player;
  single2?: Player;
  single3?: Player;
  single4?: Player;
  double1?: [Player, Player];
  double2?: [Player, Player];
  double3?: [Player, Player];
  double4?: [Player, Player];
  subtitudes?: Player[];
  system?: RankingSystem;

  /**
   * Per player, the levels on the playing date of the encounter, which order
   * the players (BAD-407, A4). Who may play follows the May levels instead,
   * `rankingPlaces[0]` on each player.
   */
  orderLevels?: Map<string, DisciplineLevels>;
  /** The date `orderLevels` were looked up for. */
  orderRankingDate?: CalendarDate;

  /**
   * Per player on the line-up, titulars and substitutes, all their club
   * memberships with the club's id and name (BAD-460).
   */
  memberships?: Map<string, ClubPlayerMembership[]>;

  /**
   * The doubles of the opponent's saved line-up for this encounter, double 1
   * to 4 as player ids; undefined while the opponent saved none (BAD-461).
   */
  opponentDoubles?: (string[] | undefined)[];

  /**
   * The saved line-ups of the club's teams for other encounters on the same
   * day in Brussels as this encounter, also the club's other team in this
   * encounter (BAD-454). Empty for an encounter without a date.
   */
  otherLineUps?: OtherLineUp[];
}

/** Another saved line-up of the club on the same day (BAD-454). */
export interface OtherLineUp {
  encounterId: string;
  /** The planned start of the other encounter. */
  date: Date;
  /** The start time in Brussels, `HH:mm`. */
  time: string;
  home?: { id: string; name?: string };
  away?: { id: string; name?: string };
  /** The club's team the line-up belongs to. */
  team: { id: string; name?: string };
  /** Titulars and substitutes on that line-up. */
  playerIds: string[];
}
