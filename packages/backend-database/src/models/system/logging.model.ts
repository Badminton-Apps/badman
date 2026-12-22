import { LoggingAction } from "@badman/utils";
import { CreationOptional, InferAttributes, InferCreationAttributes } from "sequelize";
import {
  BelongsTo,
  Column,
  DataType,
  Default,
  ForeignKey,
  Index,
  IsUUID,
  Model,
  PrimaryKey,
  Table,
} from "sequelize-typescript";
import { Relation } from "../../wrapper";
import { Player } from "../player.model";

@Table({
  timestamps: true,
  schema: "system",
  tableName: "Logs",
})
export class Logging extends Model<InferAttributes<Logging>, InferCreationAttributes<Logging>> {
  @Default(DataType.UUIDV4)
  @IsUUID(4)
  @PrimaryKey
  @Column(DataType.UUIDV4)
  declare id: CreationOptional<string>;

  declare updatedAt?: Date;
  declare createdAt?: Date;

  @BelongsTo(() => Player, { foreignKey: "playerId", onDelete: "SET NULL" })
  player?: Relation<Player>;

  @ForeignKey(() => Player)
  @Index
  @Column(DataType.UUIDV4)
  playerId?: string;

  @Column(DataType.STRING)
  action!: LoggingAction;

  @Column({
    type: DataType.JSON,
  })
  meta?: unknown;
}
