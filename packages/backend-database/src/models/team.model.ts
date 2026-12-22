import { getLetterForRegion, SubEventTypeEnum, UseForTeamName } from "@badman/utils";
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
import {
  BelongsToGetAssociationMixin,
  BelongsToManyAddAssociationMixin,
  BelongsToManyAddAssociationsMixin,
  BelongsToManyCountAssociationsMixin,
  BelongsToManyGetAssociationsMixin,
  BelongsToManyHasAssociationMixin,
  BelongsToManyHasAssociationsMixin,
  BelongsToManyRemoveAssociationMixin,
  BelongsToManyRemoveAssociationsMixin,
  BelongsToManySetAssociationsMixin,
  BelongsToSetAssociationMixin,
  CreateOptions,
  CreationOptional,
  UpdateOptions,
  HasManyAddAssociationMixin,
  HasManyAddAssociationsMixin,
  HasManyCountAssociationsMixin,
  HasManyGetAssociationsMixin,
  HasManyHasAssociationMixin,
  HasManyHasAssociationsMixin,
  HasManyRemoveAssociationMixin,
  HasManyRemoveAssociationsMixin,
  HasManySetAssociationsMixin,
  HasOneGetAssociationMixin,
  HasOneSetAssociationMixin,
  InferAttributes,
  InferCreationAttributes,
} from "sequelize";
import {
  BeforeBulkCreate,
  BeforeBulkUpdate,
  BeforeCreate,
  BeforeUpdate,
  BelongsTo,
  BelongsToMany,
  Column,
  DataType,
  Default,
  ForeignKey,
  HasMany,
  HasOne,
  Index,
  IsUUID,
  Model,
  PrimaryKey,
  Table,
} from "sequelize-typescript";
import { PlayerWithTeamMembershipType } from "../_interception";
import { Slugify } from "../types";
import { Relation } from "../wrapper";
import { Club } from "./club.model";
import {
  EncounterCompetition,
  EventEntry,
  EventEntryNewInput,
  EventEntryUpdateInput,
  Location,
  SubEventCompetition,
} from "./event";
import { Player, PlayerTeamInput } from "./player.model";
import { Role } from "./security";
import { TeamPlayerMembership } from "./team-player-membership.model";

@Table({
  timestamps: true,
  // Soft delete (BAD-475): destroy() sets deletedAt, normal queries skip deleted teams.
  paranoid: true,
  schema: "public",
})
@ObjectType({ description: "A Team" })

// This allows typing on the model, but of course adds some typing overhead
// <
//   InferAttributes<Team>,
//   InferCreationAttributes<Team>
// >
export class Team extends Model<InferAttributes<Team>, InferCreationAttributes<Team>> {
  @Default(DataType.UUIDV4)
  @IsUUID(4)
  @PrimaryKey
  @Field(() => ID)
  @Column(DataType.UUIDV4)
  declare id: CreationOptional<string>;

  @Field(() => Date, { nullable: true })
  override updatedAt?: Date;

  @Field(() => Date, { nullable: true })
  override createdAt?: Date;

  // Who soft deleted the record (BAD-475). No foreign key: like the actor of an audit entry,
  // it stays when that player is removed. Not a GraphQL field, so no input type can set it.
  @Column(DataType.UUIDV4)
  declare deletedById?: string | null;

  @Field(() => String, { nullable: true })
  @Column(DataType.STRING)
  name?: string;

  @Field(() => Int, { nullable: false })
  @Column(DataType.NUMBER)
  season?: number;

  /** A TIME column: Postgres returns it as "HH:mm:ss", clients send "HH:mm". */
  @Field(() => String, { nullable: true })
  @Column(DataType.TIME)
  preferredTime?: string;

  /**
   * CONTEXT:
   *
   * Team.link is the cross-season continuity identifier.
   * When registering a team for a new season, the link should be reused if possible.
   *
   * If it's not reused when registering a team for a new season,
   * previous-season lookups and validation fail silently. The current name "link" is ambiguous.
   *
   */
  @Field(() => ID, {
    description:
      "Cross-season continuity id. Reuse this link when registering the same team in a new season.",
  })
  @Default(DataType.UUIDV4)
  @IsUUID(4)
  @Column(DataType.UUIDV4)
  link!: CreationOptional<string>;

  @Field(() => String, { nullable: true })
  @Column(
    DataType.ENUM("sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday")
  )
  preferredDay?: string;

  @Field(() => String, { nullable: true })
  @Column(DataType.STRING)
  abbreviation?: string;

  @HasOne(() => EventEntry, "teamId")
  entry?: Relation<EventEntry>;

  @Field(() => Club, { nullable: true })
  @BelongsTo(() => Club, { foreignKey: "clubId", onDelete: "RESTRICT" })
  club?: Relation<Club>;

  @Field(() => ID, { nullable: true })
  @ForeignKey(() => Club)
  @Index("club_index")
  @Column(DataType.UUIDV4)
  clubId?: string;

  // Unique among teams that are not deleted (BAD-475). Keep in sync with
  // database/migrations/20261223100100-soft_delete_unique_indexes.js.
  @Index({ name: "teams_slug_active_key", unique: true, where: { deletedAt: null } })
  @Field(() => String, { nullable: true })
  @Column(DataType.STRING)
  slug?: string;

  @Field(() => [PlayerWithTeamMembershipType], { nullable: true })
  @BelongsToMany(() => Player, () => TeamPlayerMembership)
  players?: (Player & { TeamPlayerMembership: TeamPlayerMembership })[];

  @Field(() => String)
  @Column({
    type: DataType.STRING,
  })
  type!: SubEventTypeEnum;

  @Field(() => Player, { nullable: true })
  @BelongsTo(() => Player, { foreignKey: "captainId", onDelete: "SET NULL" })
  captain?: Relation<Player>;

  @Field(() => ID, { nullable: true })
  @Column(DataType.UUIDV4)
  captainId?: string;

  @Field(() => Location, { nullable: true })
  @BelongsTo(() => Location, { foreignKey: "prefferedLocationId", onDelete: "SET NULL" })
  prefferedLocation?: Relation<Location>;

  @Field(() => ID, { nullable: true })
  @Column(DataType.UUIDV4)
  prefferedLocationId?: string;

  @Field(() => Location, { nullable: true })
  @BelongsTo(() => Location, { foreignKey: "prefferedLocation2Id", onDelete: "SET NULL" })
  prefferedLocation2?: Relation<Location>;

  @Field(() => ID, { nullable: true })
  @Column(DataType.UUIDV4)
  prefferedLocation2Id?: string;

  @Field(() => String, { nullable: true })
  @Column(DataType.STRING)
  email?: string;

  @Field(() => String, { nullable: true })
  @Column(DataType.STRING)
  phone?: string;

  @Field(() => Int)
  @Column({ type: DataType.NUMBER, defaultValue: 1 })
  teamNumber!: CreationOptional<number>;

  @HasMany(() => EncounterCompetition, { foreignKey: "homeTeamId", onDelete: "RESTRICT" })
  homeEncounters?: Relation<EncounterCompetition>;

  @HasMany(() => EncounterCompetition, { foreignKey: "awayTeamId", onDelete: "RESTRICT" })
  awayEncounters?: Relation<EncounterCompetition>;

  @Field(() => [Role], { nullable: true })
  @HasMany(() => Role, {
    foreignKey: "linkId",
    constraints: false,
    scope: {
      linkType: "team",
    },
  })
  roles?: Relation<Role[]>;

  // #region hooks
  @BeforeBulkCreate
  static async setAbbriviations(instances: Team[], options: CreateOptions) {
    for (const instance of instances ?? []) {
      await this.setAbbriviation(instance, options);
    }
  }

  @BeforeCreate
  static async setAbbriviation(instance: Team, options: CreateOptions) {
    if (instance.isNewRecord) {
      await this.generateName(instance, options);
      await this.generateAbbreviation(instance, options);
    }
  }

  @BeforeUpdate
  static async regenerateOnUpdate(instance: Team, options: UpdateOptions) {
    if (instance.changed("teamNumber") || instance.changed("type")) {
      await this.generateName(instance, options as CreateOptions);
      await this.generateAbbreviation(instance, options as CreateOptions);
    }
  }

  @BeforeBulkUpdate
  static async regenerateOnBulkUpdate(options: UpdateOptions & { instance?: Team }) {
    if (options.instance) {
      await this.regenerateOnUpdate(options.instance, options);
    }
  }

  static async generateName(instance: Team, options?: CreateOptions, club?: Club) {
    club = club ?? (await instance.getClub({ transaction: options?.transaction, paranoid: false }));

    switch (club?.useForTeamName ?? UseForTeamName.NAME) {
      case UseForTeamName.FULL_NAME:
        instance.name = `${club.fullName} ${instance.teamNumber}${getLetterForRegion(instance.type, "vl")}`;
        break;
      case UseForTeamName.ABBREVIATION:
        instance.name = `${club.abbreviation} ${instance.teamNumber}${getLetterForRegion(instance.type, "vl")}`;
        break;
      case UseForTeamName.NAME:
        instance.name = `${club.name} ${instance.teamNumber}${getLetterForRegion(instance.type, "vl")}`;
        break;

      default:
      case UseForTeamName.TEAM_NAME:
        instance.name = `${club.teamName} ${instance.teamNumber}${getLetterForRegion(instance.type, "vl")}`;
        break;
    }
  }

  static async generateAbbreviation(instance: Team, options?: CreateOptions, club?: Club) {
    club = club ?? (await instance.getClub({ transaction: options?.transaction, paranoid: false }));

    instance.abbreviation = `${club.abbreviation} ${instance.teamNumber}${getLetterForRegion(instance.type, "vl")}`;
  }
  // #endregion

  regenerateSlug!: Slugify<Team>;

  // Belongs to Club
  getClub!: BelongsToGetAssociationMixin<Club>;
  setClub!: BelongsToSetAssociationMixin<Club, string>;

  // Belongs to many Player
  getPlayers!: BelongsToManyGetAssociationsMixin<Player>;
  setPlayer!: BelongsToManySetAssociationsMixin<Player, string>;
  addPlayers!: BelongsToManyAddAssociationsMixin<Player, string>;
  addPlayer!: BelongsToManyAddAssociationMixin<Player, string>;
  removePlayer!: BelongsToManyRemoveAssociationMixin<Player, string>;
  removePlayers!: BelongsToManyRemoveAssociationsMixin<Player, string>;
  hasPlayer!: BelongsToManyHasAssociationMixin<Player, string>;
  hasPlayers!: BelongsToManyHasAssociationsMixin<Player, string>;
  countPlayer!: BelongsToManyCountAssociationsMixin;

  // Belongs to many SubEvent
  getSubEvents!: BelongsToManyGetAssociationsMixin<SubEventCompetition>;
  setSubEvents!: BelongsToManySetAssociationsMixin<SubEventCompetition, string>;
  addSubEvents!: BelongsToManyAddAssociationsMixin<SubEventCompetition, string>;
  addSubEvent!: BelongsToManyAddAssociationMixin<SubEventCompetition, string>;
  removeSubEvent!: BelongsToManyRemoveAssociationMixin<SubEventCompetition, string>;
  removeSubEvents!: BelongsToManyRemoveAssociationsMixin<SubEventCompetition, string>;
  hasSubEvent!: BelongsToManyHasAssociationMixin<SubEventCompetition, string>;
  hasSubEvents!: BelongsToManyHasAssociationsMixin<SubEventCompetition, string>;
  countSubEvent!: BelongsToManyCountAssociationsMixin;

  // Has many HomeEncounter
  getHomeEncounters!: HasManyGetAssociationsMixin<EncounterCompetition>;
  setHomeEncounters!: HasManySetAssociationsMixin<EncounterCompetition, string>;
  addHomeEncounters!: HasManyAddAssociationsMixin<EncounterCompetition, string>;
  addHomeEncounter!: HasManyAddAssociationMixin<EncounterCompetition, string>;
  removeHomeEncounter!: HasManyRemoveAssociationMixin<EncounterCompetition, string>;
  removeHomeEncounters!: HasManyRemoveAssociationsMixin<EncounterCompetition, string>;
  hasHomeEncounter!: HasManyHasAssociationMixin<EncounterCompetition, string>;
  hasHomeEncounters!: HasManyHasAssociationsMixin<EncounterCompetition, string>;
  countHomeEncounters!: HasManyCountAssociationsMixin;

  // Has many AwayEncounter
  getAwayEncounters!: HasManyGetAssociationsMixin<EncounterCompetition>;
  setAwayEncounters!: HasManySetAssociationsMixin<EncounterCompetition, string>;
  addAwayEncounters!: HasManyAddAssociationsMixin<EncounterCompetition, string>;
  addAwayEncounter!: HasManyAddAssociationMixin<EncounterCompetition, string>;
  removeAwayEncounter!: HasManyRemoveAssociationMixin<EncounterCompetition, string>;
  removeAwayEncounters!: HasManyRemoveAssociationsMixin<EncounterCompetition, string>;
  hasAwayEncounter!: HasManyHasAssociationMixin<EncounterCompetition, string>;
  hasAwayEncounters!: HasManyHasAssociationsMixin<EncounterCompetition, string>;
  countAwayEncounters!: HasManyCountAssociationsMixin;

  // Belongs to Captain
  getCaptain!: BelongsToGetAssociationMixin<Player>;
  setCaptain!: BelongsToSetAssociationMixin<Player, string>;

  // Has one Entry
  getEntry!: HasOneGetAssociationMixin<EventEntry>;
  setEntry!: HasOneSetAssociationMixin<EventEntry, string>;

  // Has one PrefferedLocation
  getPrefferedLocation!: BelongsToGetAssociationMixin<Location>;
  setPrefferedLocation!: BelongsToSetAssociationMixin<Location, string>;
  // Has one PrefferedLocation
  getPrefferedLocation2!: BelongsToGetAssociationMixin<Location>;
  setPrefferedLocation2!: BelongsToSetAssociationMixin<Location, string>;

  // Has many Roles
  getRoles!: HasManyGetAssociationsMixin<Role>;
  setRoles!: HasManySetAssociationsMixin<Role, string>;
  addRoles!: HasManyAddAssociationsMixin<Role, string>;
  addRole!: HasManyAddAssociationMixin<Role, string>;
  removeRole!: HasManyRemoveAssociationMixin<Role, string>;
  removeRoles!: HasManyRemoveAssociationsMixin<Role, string>;
  hasRole!: HasManyHasAssociationMixin<Role, string>;
  hasRoles!: HasManyHasAssociationsMixin<Role, string>;
  countRoles!: HasManyCountAssociationsMixin;
}

/**
 * The fields an update may send (BAD-469). `link` (the cross-season id) is
 * fixed after creation. A changed `clubId`, `captainId` or preferred location
 * is checked in the resolver: moving needs a global club admin, the captain
 * must be a member of the club, and a location must belong to the club.
 */
@InputType()
export class TeamUpdateInput extends PartialType(
  PickType(Team, [
    "id",
    "name",
    "season",
    "preferredTime",
    "preferredDay",
    "abbreviation",
    "clubId",
    "slug",
    "type",
    "captainId",
    "prefferedLocationId",
    "prefferedLocation2Id",
    "email",
    "phone",
  ] as const),
  InputType
) {
  // Include the entry
  @Field(() => EventEntryUpdateInput, { nullable: true })
  entry?: EventEntryUpdateInput;

  // Include the players
  @Field(() => [PlayerTeamInput], { nullable: true })
  players?: PlayerTeamInput[];
}

@InputType()
export class TeamNewInput extends PartialType(
  OmitType(Team, [
    "createdAt",
    "updatedAt",
    "club",
    "players",
    "captain",
    "roles",
    "entry",
    "prefferedLocation",
    "prefferedLocation2",
    "teamNumber",
    "id",
    "link",
  ] as const),
  InputType
) {
  @Field(() => ID, {
    nullable: true,
    description:
      "Cross-season continuity id. Reuse this link when registering the same team in a new season.",
  })
  link?: string;

  // teamNumber is optional on createTeam. When omitted, the server assigns
  // MAX(teamNumber)+1 for (clubId, season, type). The wizard's authoritative path
  // is submitEnrollment, which supplies final numbers per team.
  @Field(() => Int, { nullable: true })
  teamNumber?: number;

  // Include the entry
  @Field(() => EventEntryNewInput, { nullable: true })
  entry?: EventEntryNewInput;

  // Include the players
  @Field(() => [PlayerTeamInput], { nullable: true })
  players?: PlayerTeamInput[];
}
