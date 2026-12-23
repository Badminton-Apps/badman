import { Field, ID, ObjectType } from "@nestjs/graphql";
import { DataTypes } from "sequelize";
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
import { AssemblyType } from "../../../types";
import { Player } from "../../player.model";
import { Team } from "../../team.model";
import { EncounterCompetition } from "./encounter-competition.model";
import { Relation } from "../../../wrapper";

@Table({
  timestamps: true,
  tableName: "Assemblies",
  schema: "personal",
  // S2 (BAD-412): keep in sync with database/migrations/20261130100000-add_s2_missing_indexes.js
  indexes: [{ name: "assemblies_encounter_idx", fields: ["encounterId"] }],
})
@ObjectType({ description: "A assembly" })
export class Assembly extends Model<Assembly> {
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

  @Field(() => AssemblyType, { nullable: true })
  @Column({
    type: DataType.JSON,
  })
  assembly?: AssemblyData;

  @Column(DataTypes.TEXT)
  description?: string;

  @ForeignKey(() => EncounterCompetition)
  @Column(DataTypes.UUIDV4)
  encounterId?: string;

  @Field(() => EncounterCompetition, { nullable: true })
  @BelongsTo(() => EncounterCompetition, {
    foreignKey: "encounterId",
    onDelete: "CASCADE",
  })
  encounterCompetition?: Relation<EncounterCompetition>;

  @ForeignKey(() => Team)
  @Field(() => ID, { nullable: true })
  @Column(DataTypes.UUIDV4)
  teamId?: string;

  @Field(() => Team, { nullable: true })
  @BelongsTo(() => Team, {
    foreignKey: "teamId",
    onDelete: "CASCADE",
  })
  team?: Relation<Team>;

  @ForeignKey(() => Player)
  @Field(() => ID, { nullable: true })
  @Column(DataTypes.UUIDV4)
  captainId?: string;

  @Field(() => Player, { nullable: true })
  @BelongsTo(() => Player, {
    foreignKey: "captainId",
    onDelete: "CASCADE",
  })
  captain?: Relation<Player>;

  @ForeignKey(() => Player)
  @Field(() => ID, { nullable: true })
  @Column(DataTypes.UUIDV4)
  playerId?: string;

  @Field(() => Player, { nullable: true })
  @BelongsTo(() => Player, {
    foreignKey: "playerId",
    onDelete: "CASCADE",
  })
  player?: Relation<Player>;

  @Field(() => Boolean, { nullable: false })
  @Column(DataType.BOOLEAN)
  isComplete?: boolean;

  // The line-up at the planned start (C320 art. 75§3, 76§1; BAD-494). From the start only the
  // game leader changes the line-up; the first change keeps a copy of the line-up as it was.
  // Keep in sync with database/migrations/20261221100000-keep_start_lineup.js

  @Field(() => AssemblyType, {
    nullable: true,
    description:
      "The line-up as it was at the planned start, kept by the first change after the start. Null while `changedAfterStartAt` is null: then `assembly` is still the line-up from the start. Also null when no line-up was saved before the start.",
  })
  @Column({ type: DataType.JSON })
  startAssembly?: AssemblyData;

  @Field(() => ID, {
    nullable: true,
    description: "The captain at the planned start, kept with `startAssembly`.",
  })
  @Column(DataTypes.UUIDV4)
  startCaptainId?: string;

  @Field(() => Date, {
    nullable: true,
    description:
      "When the line-up was first changed after the planned start. Null when it was not changed since the start.",
  })
  @Column(DataType.DATE)
  changedAfterStartAt?: Date;

  @Field(() => String, {
    nullable: true,
    description:
      "The date (yyyy-MM-dd) whose ranking orders the line-up from the start: the playing date the line-up was last checked against before the start. Saves before the start follow a moved encounter; changes after the start keep it, also when the encounter is moved later. Null for an encounter without a date.",
  })
  @Column(DataType.DATEONLY)
  rankingDate?: string | null;
}

export interface AssemblyData {
  single1?: string;
  single2?: string;
  single3?: string;
  single4?: string;
  double1?: string[];
  double2?: string[];
  double3?: string[];
  double4?: string[];
  subtitudes?: string[];
}
