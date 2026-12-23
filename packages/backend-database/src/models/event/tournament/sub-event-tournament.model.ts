import {
  BeforeBulkDestroy,
  BeforeDestroy,
  BelongsTo,
  BelongsToMany,
  Column,
  DataType,
  Default,
  ForeignKey,
  HasMany,
  IsUUID,
  Model,
  PrimaryKey,
  Table,
  Unique,
} from "sequelize-typescript";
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
  BuildOptions,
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
} from "sequelize";
import { EventTournament } from "./event-tournament.model";
import { RankingGroupSubEventTournamentMembership } from "./group-subevent-membership.model";
import { DrawTournament } from "./draw-tournament.model";
import { RankingGroup } from "../../ranking";
import { GameType, SubEventTypeEnum } from "@badman/utils";
import { EventEntry } from "../entry.model";
import { Field, ID, Int, ObjectType } from "@nestjs/graphql";
import { Relation } from "../../../wrapper";
import { forceHardDestroy } from "../../../soft-delete/hard-destroy";

@Table({
  timestamps: true,
  // Hidden together with a removed event (BAD-506); destroy() stays a hard delete.
  paranoid: true,
  schema: "event",
})
@ObjectType({ description: "A SubEventTournament" })
export class SubEventTournament extends Model {
  /** Set when its event is removed (BAD-506); cleared when the event is restored. */
  declare deletedAt?: Date | null;

  // A destroy() stays a hard delete (BAD-506): only removing the event hides these rows.
  @BeforeDestroy
  static hardDestroy(_instance: SubEventTournament, options: DestroyOptions) {
    forceHardDestroy(options);
  }

  @BeforeBulkDestroy
  static hardBulkDestroy(options: DestroyOptions) {
    forceHardDestroy(options);
  }

  constructor(values?: Partial<SubEventTournament>, options?: BuildOptions) {
    super(values, options);
  }

  @Default(DataType.UUIDV4)
  @IsUUID(4)
  @PrimaryKey
  @Field(() => ID)
  @Column(DataType.UUIDV4)
  override id!: string;

  @Field(() => Date, { nullable: true })
  override updatedAt?: Date;

  @Field(() => Date, { nullable: true })
  override createdAt?: Date;

  @Unique("SubEventTournaments_unique_constraint")
  @Field(() => String, { nullable: true })
  @Column(DataType.STRING)
  name?: string;

  @Unique("SubEventTournaments_unique_constraint")
  @Field(() => String, { nullable: true })
  @Column(DataType.ENUM("M", "F", "MX", "MINIBAD"))
  eventType?: SubEventTypeEnum;

  @Unique("SubEventTournaments_unique_constraint")
  @Field(() => String, { nullable: true })
  @Column(DataType.ENUM("S", "D", "MX"))
  gameType?: GameType;

  @Field(() => Int, { nullable: true })
  @Column(DataType.NUMBER)
  level?: number;

  @Unique("SubEventTournaments_unique_constraint")
  @Field(() => String, { nullable: true })
  @Column(DataType.STRING)
  visualCode?: string;

  @BelongsToMany(() => RankingGroup, () => RankingGroupSubEventTournamentMembership)
  rankingGroups?: Relation<RankingGroup[]>;

  @Field(() => [DrawTournament], { nullable: true })
  @HasMany(() => DrawTournament, {
    foreignKey: "subeventId",
    onDelete: "CASCADE",
  })
  drawTournaments?: Relation<DrawTournament[]>;

  @Field(() => EventTournament, { nullable: true })
  @BelongsTo(() => EventTournament, {
    foreignKey: "eventId",
    onDelete: "CASCADE",
  })
  event?: Relation<EventTournament>;

  @Unique("SubEventTournaments_unique_constraint")
  @ForeignKey(() => EventTournament)
  @Field(() => ID, { nullable: true })
  @Column(DataType.UUIDV4)
  eventId?: string;

  @HasMany(() => EventEntry, {
    foreignKey: "subEventId",
    onDelete: "CASCADE",
    scope: {
      entryType: "tournament",
    },
  })
  eventEntries?: Relation<EventEntry[]>;

  // Belongs to many Group
  getRankingGroups!: BelongsToManyGetAssociationsMixin<RankingGroup>;
  setRankingGroups!: BelongsToManySetAssociationsMixin<RankingGroup, string>;
  addRankingGroups!: BelongsToManyAddAssociationsMixin<RankingGroup, string>;
  addRankingGroup!: BelongsToManyAddAssociationMixin<RankingGroup, string>;
  removeRankingGroup!: BelongsToManyRemoveAssociationMixin<RankingGroup, string>;
  removeRankingGroups!: BelongsToManyRemoveAssociationsMixin<RankingGroup, string>;
  hasRankingGroup!: BelongsToManyHasAssociationMixin<RankingGroup, string>;
  hasRankingGroups!: BelongsToManyHasAssociationsMixin<RankingGroup, string>;
  countRankingGroup!: BelongsToManyCountAssociationsMixin;

  // Has many Draw
  getDrawTournaments!: HasManyGetAssociationsMixin<DrawTournament>;
  setDrawTournaments!: HasManySetAssociationsMixin<DrawTournament, string>;
  addDrawTournaments!: HasManyAddAssociationsMixin<DrawTournament, string>;
  addDrawTournament!: HasManyAddAssociationMixin<DrawTournament, string>;
  removeDrawTournament!: HasManyRemoveAssociationMixin<DrawTournament, string>;
  removeDrawTournaments!: HasManyRemoveAssociationsMixin<DrawTournament, string>;
  hasDrawTournament!: HasManyHasAssociationMixin<DrawTournament, string>;
  hasDrawTournaments!: HasManyHasAssociationsMixin<DrawTournament, string>;
  countDrawTournaments!: HasManyCountAssociationsMixin;

  // Belongs to Event
  getEvent!: BelongsToGetAssociationMixin<EventTournament>;
  setEvent!: BelongsToSetAssociationMixin<EventTournament, string>;

  // Has many EventEntry
  getEventEntrys!: HasManyGetAssociationsMixin<EventEntry>;
  setEventEntrys!: HasManySetAssociationsMixin<EventEntry, string>;
  addEventEntrys!: HasManyAddAssociationsMixin<EventEntry, string>;
  addEventEntry!: HasManyAddAssociationMixin<EventEntry, string>;
  removeEventEntry!: HasManyRemoveAssociationMixin<EventEntry, string>;
  removeEventEntrys!: HasManyRemoveAssociationsMixin<EventEntry, string>;
  hasEventEntry!: HasManyHasAssociationMixin<EventEntry, string>;
  hasEventEntrys!: HasManyHasAssociationsMixin<EventEntry, string>;
  countEventEntrys!: HasManyCountAssociationsMixin;
}
