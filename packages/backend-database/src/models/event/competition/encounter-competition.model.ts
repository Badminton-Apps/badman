import { Field, ID, InputType, Int, ObjectType } from "@nestjs/graphql";
import {
  BelongsToGetAssociationMixin,
  BelongsToSetAssociationMixin,
  CreationOptional,
  DestroyOptions,
  HasManyAddAssociationMixin,
  HasManyAddAssociationsMixin,
  HasManyCountAssociationsMixin,
  HasManyGetAssociationsMixin,
  HasManyHasAssociationMixin,
  HasManyHasAssociationsMixin,
  HasManyRemoveAssociationMixin,
  HasManyRemoveAssociationsMixin,
  HasManySetAssociationsMixin,
  InferAttributes,
  InferCreationAttributes,
  Op,
} from "sequelize";
import {
  BeforeBulkDestroy,
  BeforeDestroy,
  BelongsTo,
  Column,
  DataType,
  Default,
  ForeignKey,
  HasMany,
  IsUUID,
  Model,
  PrimaryKey,
  Table,
} from "sequelize-typescript";
import { GameLinkType } from "@badman/utils";
import { Relation } from "../../../wrapper";
import { Comment } from "../../comment.model";
import { Notification } from "../../personal";
import { Player } from "../../player.model";
import { Team } from "../../team.model";
import { Game } from "../game.model";
import { Location } from "../location.model";
import { Assembly } from "./assembly.model";
import { DrawCompetition } from "./draw-competition.model";
import { EncounterChange } from "./encounter-change";
import { forceHardDestroy } from "../../../soft-delete/hard-destroy";

@Table({
  timestamps: true,
  // Hidden together with a removed event (BAD-506); destroy() stays a hard delete.
  paranoid: true,
  schema: "event",
  // S2 (BAD-412): keep in sync with database/migrations/20261130100000-add_s2_missing_indexes.js
  indexes: [
    { name: "encounter_competitions_draw_idx", fields: ["drawId"] },
    { name: "encounter_competitions_home_team_date_idx", fields: ["homeTeamId", "date"] },
    { name: "encounter_competitions_away_team_date_idx", fields: ["awayTeamId", "date"] },
  ],
})
@ObjectType({ description: "A EncounterCompetition" })
export class EncounterCompetition extends Model<
  InferAttributes<EncounterCompetition>,
  InferCreationAttributes<EncounterCompetition>
> {
  /** Set when its event is removed (BAD-506); cleared when the event is restored. */
  declare deletedAt?: Date | null;

  // A destroy() stays a hard delete (BAD-506): only removing the event hides these rows.
  @BeforeDestroy
  static hardDestroy(_instance: EncounterCompetition, options: DestroyOptions) {
    forceHardDestroy(options);
  }

  @BeforeBulkDestroy
  static hardBulkDestroy(options: DestroyOptions) {
    forceHardDestroy(options);
  }

  @Field(() => ID)
  @Default(DataType.UUIDV4)
  @IsUUID(4)
  @PrimaryKey
  @Column(DataType.UUIDV4)
  declare id: CreationOptional<string>;

  @Field(() => Date, { nullable: true })
  override updatedAt?: Date;

  @Field(() => Date, { nullable: true })
  override createdAt?: Date;

  @Field(() => Date, { nullable: true })
  @Column(DataType.DATE)
  date?: Date;

  @Field(() => Date, { nullable: true })
  @Column(DataType.DATE)
  originalDate?: Date;

  @HasMany(() => Game, {
    foreignKey: "linkId",
    constraints: false,
    scope: {
      linkType: GameLinkType.COMPETITION,
    },
  })
  games?: Relation<Game[]>;

  @Field(() => DrawCompetition, { nullable: true })
  @BelongsTo(() => DrawCompetition, {
    foreignKey: "drawId",
    onDelete: "CASCADE",
  })
  drawCompetition?: Relation<DrawCompetition>;

  @ForeignKey(() => DrawCompetition)
  @Field(() => ID, { nullable: true })
  @Column(DataType.UUIDV4)
  drawId?: string;

  @Field(() => Team, { nullable: true })
  @BelongsTo(() => Team, { foreignKey: "homeTeamId", onDelete: "RESTRICT" })
  home?: Relation<Team>;

  @Field(() => Int)
  @Default(0)
  @Column(DataType.NUMBER)
  homeScore!: CreationOptional<number>;

  @ForeignKey(() => Team)
  @Field(() => ID, { nullable: true })
  @Column(DataType.UUIDV4)
  homeTeamId?: string;

  @Field(() => Team, { nullable: true })
  @BelongsTo(() => Team, { foreignKey: "awayTeamId", onDelete: "RESTRICT" })
  away?: Relation<Team>;

  @Field(() => Int)
  @Default(0)
  @Column(DataType.NUMBER)
  awayScore!: CreationOptional<number>;

  @ForeignKey(() => Team)
  @Field(() => ID, { nullable: true })
  @Column(DataType.UUIDV4)
  awayTeamId?: string;

  @Field(() => Player, { nullable: true })
  @BelongsTo(() => Player, "tempHomeCaptainId")
  tempHomeCaptain?: Relation<Player>;

  @ForeignKey(() => Player)
  @Field(() => ID, { nullable: true })
  @Column(DataType.UUIDV4)
  tempHomeCaptainId?: string;

  @Field(() => Player, { nullable: true })
  @BelongsTo(() => Player, "tempAwayCaptainId")
  tempAwayCaptain?: Relation<Player>;

  @ForeignKey(() => Player)
  @Field(() => ID, { nullable: true })
  @Column(DataType.UUIDV4)
  tempAwayCaptainId?: string;

  @Field(() => Date, { nullable: true })
  @Column(DataType.DATE)
  dateSyncedAt?: Date;

  @Field(() => Date, { nullable: true })
  @Column({ type: DataType.DATE, allowNull: true })
  scoresSyncedAt?: Date | null;

  @Field(() => String, { nullable: true })
  @Column(DataType.STRING)
  visualCode?: string;

  @Field(() => Player, { nullable: true })
  @BelongsTo(() => Player, { foreignKey: "gameLeaderId", onDelete: "SET NULL" })
  gameLeader?: Relation<Player>;

  @ForeignKey(() => Player)
  @Field(() => ID, { nullable: true })
  @Column(DataType.UUIDV4)
  gameLeaderId?: string;

  @Field(() => Player, { nullable: true })
  @BelongsTo(() => Player, { foreignKey: "enteredById", onDelete: "SET NULL" })
  enteredBy?: Relation<Player>;

  @Field(() => Player, { nullable: true })
  @BelongsTo(() => Player, { foreignKey: "acceptedById", onDelete: "SET NULL" })
  acceptedBy?: Relation<Player>;

  @Field(() => Boolean, { nullable: false })
  @Column(DataType.BOOLEAN)
  finished?: boolean;

  @Field(() => Boolean, { nullable: false })
  @Column(DataType.BOOLEAN)
  homeCaptainPresent?: boolean;

  @Field(() => Boolean, { nullable: false })
  @Column(DataType.BOOLEAN)
  awayCaptainPresent?: boolean;

  @Field(() => Boolean, { nullable: false })
  @Column(DataType.BOOLEAN)
  gameLeaderPresent?: boolean;

  @Field(() => Boolean, { nullable: false })
  @Column(DataType.BOOLEAN)
  gameLeaderAccepted?: boolean;

  @Field(() => Boolean, { nullable: false })
  @Column(DataType.BOOLEAN)
  homeCaptainAccepted?: boolean;

  @Field(() => Boolean, { nullable: false })
  @Column(DataType.BOOLEAN)
  awayCaptainAccepted?: boolean;

  @Field(() => Date, { nullable: true })
  @Column(DataType.DATE)
  enteredOn?: Date;

  @Field(() => Date, { nullable: true })
  @Column(DataType.DATE)
  acceptedOn?: Date;

  @Field(() => Boolean, { nullable: true })
  @Column(DataType.BOOLEAN)
  accepted?: boolean;

  @Field(() => String, { nullable: true })
  @Column(DataType.STRING)
  shuttle?: string;

  @Field(() => String, { nullable: true })
  @Column(DataType.STRING)
  startHour?: string;

  @Field(() => String, { nullable: true })
  @Column(DataType.STRING)
  endHour?: string;

  @Field(() => [EncounterChange], { nullable: true })
  @HasMany(() => EncounterChange, {
    foreignKey: "encounterId",
    onDelete: "CASCADE",
  })
  encounterChanges?: Relation<EncounterChange[]>;

  @Field(() => Location, { nullable: true })
  @BelongsTo(() => Location, {
    foreignKey: "locationId",
    onDelete: "SET NULL",
  })
  location?: Relation<Location>;

  @ForeignKey(() => Location)
  @Field(() => ID, { nullable: true })
  @Column(DataType.UUIDV4)
  locationId?: string;

  @Field(() => Location, { nullable: true })
  @BelongsTo(() => Location, {
    foreignKey: "originalLocationId",
    onDelete: "SET NULL",
  })
  originalLocation?: Relation<Location>;

  @ForeignKey(() => Location)
  @Field(() => ID, { nullable: true })
  @Column(DataType.UUIDV4)
  originalLocationId?: string;

  @HasMany(() => Notification, {
    foreignKey: "linkId",
    constraints: false,
    scope: {
      linkType: "encounter",
    },
  })
  notifications?: Relation<Notification[]>;

  @Field(() => [Assembly], { nullable: true })
  @HasMany(() => Assembly, {
    foreignKey: "encounterId",
    onDelete: "CASCADE",
  })
  assemblies?: Relation<Assembly[]>;

  @Field(() => [Comment], { nullable: true })
  @HasMany(() => Comment, {
    foreignKey: "linkId",
    constraints: false,
    scope: {
      linkType: {
        [Op.or]: ["home_comment", "away_comment", "game_leader_comment"],
      },
    },
  })
  confirmComments?: Relation<Comment[]>;

  @Field(() => [Comment], { nullable: true })
  @HasMany(() => Comment, {
    foreignKey: "linkId",
    constraints: false,
    scope: {
      linkType: "home_comment",
    },
  })
  homeComments?: Relation<Comment[]>;

  @Field(() => [Comment], { nullable: true })
  @HasMany(() => Comment, {
    foreignKey: "linkId",
    constraints: false,
    scope: {
      linkType: "away_comment",
    },
  })
  awayComments?: Relation<Comment[]>;

  @Field(() => [Comment], { nullable: true })
  @HasMany(() => Comment, {
    foreignKey: "linkId",
    constraints: false,
    scope: {
      linkType: "game_leader_comment",
    },
  })
  gameLeaderComments?: Relation<[Comment]>;

  @Field(() => [Comment], { nullable: true })
  @HasMany(() => Comment, {
    foreignKey: "linkId",
    constraints: false,
    scope: {
      linkType: "home_comment_change",
    },
  })
  homeCommentsChange?: Relation<Comment[]>;

  @Field(() => [Comment], { nullable: true })
  @HasMany(() => Comment, {
    foreignKey: "linkId",
    constraints: false,
    scope: {
      linkType: "away_comment_change",
    },
  })
  awayCommentsChange?: Relation<Comment[]>;

  @Field(() => String, { nullable: true })
  @Column(DataType.TEXT)
  comments?: string;

  // Has many Game
  getGames!: HasManyGetAssociationsMixin<Game>;
  setGames!: HasManySetAssociationsMixin<Game, string>;
  addGames!: HasManyAddAssociationsMixin<Game, string>;
  addGame!: HasManyAddAssociationMixin<Game, string>;
  removeGame!: HasManyRemoveAssociationMixin<Game, string>;
  removeGames!: HasManyRemoveAssociationsMixin<Game, string>;
  hasGame!: HasManyHasAssociationMixin<Game, string>;
  hasGames!: HasManyHasAssociationsMixin<Game, string>;
  countGames!: HasManyCountAssociationsMixin;

  // Belongs to Draw
  getDrawCompetition!: BelongsToGetAssociationMixin<DrawCompetition>;
  setDrawCompetition!: BelongsToSetAssociationMixin<DrawCompetition, string>;

  // Belongs to Home
  getHome!: BelongsToGetAssociationMixin<Team>;
  setHome!: BelongsToSetAssociationMixin<Team, string>;

  // Belongs to Away
  getAway!: BelongsToGetAssociationMixin<Team>;
  setAway!: BelongsToSetAssociationMixin<Team, string>;

  // Belongs to player
  getAcceptedBy!: BelongsToGetAssociationMixin<Player>;
  setAcceptedBy!: BelongsToSetAssociationMixin<Player, string>;

  // Belongs to player
  getEnteredBy!: BelongsToGetAssociationMixin<Player>;
  setEnteredBy!: BelongsToSetAssociationMixin<Player, string>;

  // Has many EncounterChanges
  getEncounterChanges!: HasManyGetAssociationsMixin<EncounterChange>;

  // Has one Location
  getLocation!: BelongsToGetAssociationMixin<Location>;
  setLocation!: BelongsToSetAssociationMixin<Location, string>;

  // Belongs to GameLeader
  getGameLeader!: BelongsToGetAssociationMixin<Player>;
  setGameLeader!: BelongsToSetAssociationMixin<Player, string>;

  // Belongs to HomeCaptain
  getTempHomeCaptain!: BelongsToGetAssociationMixin<Player>;
  setTempHomeCaptain!: BelongsToSetAssociationMixin<Player, string>;

  // Belongs to AwayCaptain
  getTempAwayCaptain!: BelongsToGetAssociationMixin<Player>;
  setTempAwayCaptain!: BelongsToSetAssociationMixin<Player, string>;

  // Has many Assemblie
  getAssemblies!: HasManyGetAssociationsMixin<Assembly>;
  setAssemblies!: HasManySetAssociationsMixin<Assembly, string>;
  addAssemblies!: HasManyAddAssociationsMixin<Assembly, string>;
  addAssembly!: HasManyAddAssociationMixin<Assembly, string>;
  removeAssemblie!: HasManyRemoveAssociationMixin<Assembly, string>;
  removeAssemblies!: HasManyRemoveAssociationsMixin<Assembly, string>;
  hasAssembly!: HasManyHasAssociationMixin<Assembly, string>;
  hasAssemblies!: HasManyHasAssociationsMixin<Assembly, string>;
  countAssemblies!: HasManyCountAssociationsMixin;

  // Has many GameLeaderComment
  getGameLeaderComments!: HasManyGetAssociationsMixin<Comment>;
  setGameLeaderComments!: HasManySetAssociationsMixin<Comment, string>;
  addGameLeaderComments!: HasManyAddAssociationsMixin<Comment, string>;
  addGameLeaderComment!: HasManyAddAssociationMixin<Comment, string>;
  removeGameLeaderComment!: HasManyRemoveAssociationMixin<Comment, string>;
  removeGameLeaderComments!: HasManyRemoveAssociationsMixin<Comment, string>;

  // Has many HomeComment
  getHomeComments!: HasManyGetAssociationsMixin<Comment>;
  setHomeComments!: HasManySetAssociationsMixin<Comment, string>;
  addHomeComments!: HasManyAddAssociationsMixin<Comment, string>;
  addHomeComment!: HasManyAddAssociationMixin<Comment, string>;
  removeHomeComment!: HasManyRemoveAssociationMixin<Comment, string>;
  removeHomeComments!: HasManyRemoveAssociationsMixin<Comment, string>;
  hasHomeComment!: HasManyHasAssociationMixin<Comment, string>;
  hasHomeComments!: HasManyHasAssociationsMixin<Comment, string>;
  countHomeComments!: HasManyCountAssociationsMixin;

  // Has many AwayComment
  getAwayComments!: HasManyGetAssociationsMixin<Comment>;
  setAwayComments!: HasManySetAssociationsMixin<Comment, string>;
  addAwayComments!: HasManyAddAssociationsMixin<Comment, string>;
  addAwayComment!: HasManyAddAssociationMixin<Comment, string>;
  removeAwayComment!: HasManyRemoveAssociationMixin<Comment, string>;
  removeAwayComments!: HasManyRemoveAssociationsMixin<Comment, string>;
  hasAwayComment!: HasManyHasAssociationMixin<Comment, string>;
  hasAwayComments!: HasManyHasAssociationsMixin<Comment, string>;
  countAwayComments!: HasManyCountAssociationsMixin;

  // Has many HomeCommentsChange
  getHomeCommentsChanges!: HasManyGetAssociationsMixin<Comment>;
  setHomeCommentsChanges!: HasManySetAssociationsMixin<Comment, string>;
  addHomeCommentsChanges!: HasManyAddAssociationsMixin<Comment, string>;
  addHomeCommentsChange!: HasManyAddAssociationMixin<Comment, string>;
  removeHomeCommentsChange!: HasManyRemoveAssociationMixin<Comment, string>;
  removeHomeCommentsChanges!: HasManyRemoveAssociationsMixin<Comment, string>;
  hasHomeCommentsChange!: HasManyHasAssociationMixin<Comment, string>;
  hasHomeCommentsChanges!: HasManyHasAssociationsMixin<Comment, string>;
  countHomeCommentsChanges!: HasManyCountAssociationsMixin;

  // Has many AwayCommentsChange
  getAwayCommentsChanges!: HasManyGetAssociationsMixin<Comment>;
  setAwayCommentsChanges!: HasManySetAssociationsMixin<Comment, string>;
  addAwayCommentsChanges!: HasManyAddAssociationsMixin<Comment, string>;
  addAwayCommentsChange!: HasManyAddAssociationMixin<Comment, string>;
  removeAwayCommentsChange!: HasManyRemoveAssociationMixin<Comment, string>;
  removeAwayCommentsChanges!: HasManyRemoveAssociationsMixin<Comment, string>;
  hasAwayCommentsChange!: HasManyHasAssociationMixin<Comment, string>;
  hasAwayCommentsChanges!: HasManyHasAssociationsMixin<Comment, string>;
  countAwayCommentsChanges!: HasManyCountAssociationsMixin;

  // Has many ConfirmComments
  getConfirmComments!: HasManyGetAssociationsMixin<Comment>;
  setConfirmComments!: HasManySetAssociationsMixin<Comment, string>;
  addConfirmComments!: HasManyAddAssociationsMixin<Comment, string>;
  addConfirmComment!: HasManyAddAssociationMixin<Comment, string>;
  removeConfirmComment!: HasManyRemoveAssociationMixin<Comment, string>;
  removeConfirmComments!: HasManyRemoveAssociationsMixin<Comment, string>;
  hasConfirmComment!: HasManyHasAssociationMixin<Comment, string>;
  hasConfirmComments!: HasManyHasAssociationsMixin<Comment, string>;
  countConfirmComments!: HasManyCountAssociationsMixin;
}

@InputType()
export class updateEncounterCompetitionInput {
  @Field(() => Boolean, { nullable: true })
  gameLeaderPresent?: boolean;

  @Field(() => Boolean, { nullable: true })
  homeCaptainPresent?: boolean;

  @Field(() => Boolean, { nullable: true })
  awayCaptainPresent?: boolean;

  @Field(() => Boolean, { nullable: true })
  gameLeaderAccepted?: boolean;

  @Field(() => Boolean, { nullable: true })
  homeCaptainAccepted?: boolean;

  @Field(() => Boolean, { nullable: true })
  awayCaptainAccepted?: boolean;

  @Field(() => String, { nullable: true })
  startHour?: string;

  @Field(() => String, { nullable: true })
  endHour?: string;

  @Field(() => String, { nullable: true })
  shuttle?: string;

  @Field(() => Boolean, { nullable: true })
  accepted?: boolean;

  @Field(() => String, { nullable: true })
  acceptedById?: string;

  @Field(() => Date, { nullable: true })
  acceptedOn?: Date;

  @Field(() => Boolean, { nullable: true })
  finished?: boolean;

  @Field(() => String, { nullable: true })
  enteredById?: string;

  @Field(() => Date, { nullable: true })
  enteredOn?: Date;

  @Field(() => String, { nullable: true })
  tempHomeCaptainId?: string;

  @Field(() => String, { nullable: true })
  tempAwayCaptainId?: string;

  @Field(() => String, { nullable: true })
  comments?: string;
}

@InputType()
export class updateTempTeamCaptainInput {
  @Field(() => String, { nullable: true })
  tempHomeCaptainId?: string;

  @Field(() => String, { nullable: true })
  tempAwayCaptainId?: string;
}
