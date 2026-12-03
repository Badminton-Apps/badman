import { Field, ID, Int, ObjectType } from "@nestjs/graphql";
import {
  BelongsToGetAssociationMixin,
  BelongsToSetAssociationMixin,
  BuildOptions,
} from "sequelize";
import {
  BelongsTo,
  Column,
  DataType,
  Default,
  ForeignKey,
  IsUUID,
  Model,
  PrimaryKey,
  Table,
} from "sequelize-typescript";
import { Game } from "../event";
import { Player } from "../player.model";
import { RankingSystem } from "./ranking-system.model";
import { Relation } from "../../wrapper";

@Table({
  timestamps: true,
  schema: "ranking",
  // @Table({ indexes }) replaces the @Index decorators of a model, so every
  // index of this model is declared here. ranking_points_system_date_idx is
  // S2 (BAD-412): keep in sync with
  // database/migrations/20261130100000-add_s2_missing_indexes.js.
  // point_player_system_index exists in the database since
  // 20220531163325-cleanup_old.js; the points calculation upserts on it (BAD-417).
  indexes: [
    { name: "point_system_index", fields: ["systemId", "playerId"] },
    { name: "ranking_points_system_date_idx", fields: ["systemId", "rankingDate"] },
    { name: "point_player_system_index", unique: true, fields: ["playerId", "gameId", "systemId"] },
  ],
})
@ObjectType({ description: "A RankingPoint" })
export class RankingPoint extends Model {
  constructor(values?: Partial<RankingPoint>, options?: BuildOptions) {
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

  @Field(() => Int, { nullable: true })
  @Column(DataType.NUMBER)
  points?: number;

  @Field(() => Player, { nullable: true })
  @BelongsTo(() => Player, "playerId")
  player?: Relation<Player>;

  @Field(() => Game, { nullable: true })
  @BelongsTo(() => Game, "gameId")
  game?: Relation<Game>;

  @Field(() => RankingSystem, { nullable: true })
  @BelongsTo(() => RankingSystem, {
    foreignKey: "systemId",
    onDelete: "CASCADE",
  })
  system?: Relation<RankingSystem>;

  @ForeignKey(() => RankingSystem)
  @Field(() => Date, { nullable: true })
  @Column(DataType.DATE)
  rankingDate?: Date;

  @Field(() => Number, { nullable: true })
  @Column(DataType.DECIMAL)
  differenceInLevel?: number;

  @ForeignKey(() => RankingSystem)
  @Field(() => ID, { nullable: true })
  @Column(DataType.UUIDV4)
  systemId?: string;

  @ForeignKey(() => Player)
  @Field(() => ID, { nullable: true })
  @Column(DataType.UUIDV4)
  playerId?: string;

  @ForeignKey(() => Game)
  @Field(() => ID, { nullable: true })
  @Column(DataType.UUIDV4)
  gameId?: string;

  // Belongs to Player
  getPlayer!: BelongsToGetAssociationMixin<Player>;
  setPlayer!: BelongsToSetAssociationMixin<Player, string>;

  // Belongs to Game
  getGame!: BelongsToGetAssociationMixin<Game>;
  setGame!: BelongsToSetAssociationMixin<Game, string>;

  // Belongs to System
  getSystem!: BelongsToGetAssociationMixin<RankingSystem>;
  setSystem!: BelongsToSetAssociationMixin<RankingSystem, string>;
}
