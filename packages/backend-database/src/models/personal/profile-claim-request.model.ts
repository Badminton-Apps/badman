import { Field, ID, ObjectType, registerEnumType } from "@nestjs/graphql";
import { CreationOptional, InferAttributes, InferCreationAttributes } from "sequelize";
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
import { Player } from "../player.model";
import { Relation } from "../../wrapper";

export enum ProfileClaimRequestStatus {
  PENDING = "PENDING",
  APPROVED = "APPROVED",
  REJECTED = "REJECTED",
}

registerEnumType(ProfileClaimRequestStatus, { name: "ProfileClaimRequestStatus" });

/**
 * A login that asked to be linked to a player profile whose email it could not
 * prove (specs/041-s4-authorization-hygiene/data-model.md). An admin approves
 * (links the profile) or rejects it.
 */
@Table({
  timestamps: true,
  schema: "personal",
  // Keep in sync with database/migrations/20261210100000-add_profile_claim_requests.js
  indexes: [
    {
      name: "profile_claim_requests_pending_sub_unique",
      unique: true,
      fields: ["sub"],
      where: { status: ProfileClaimRequestStatus.PENDING },
    },
    { name: "profile_claim_requests_player_id_idx", fields: ["playerId"] },
  ],
})
@ObjectType("ProfileClaimRequest")
export class ProfileClaimRequest extends Model<
  InferAttributes<ProfileClaimRequest>,
  InferCreationAttributes<ProfileClaimRequest>
> {
  @Default(DataType.UUIDV4)
  @IsUUID(4)
  @PrimaryKey
  @Field(() => ID)
  @Column(DataType.UUIDV4)
  declare id: CreationOptional<string>;

  @Field(() => Date, { nullable: true })
  declare createdAt?: Date;

  @Field(() => Date, { nullable: true })
  declare updatedAt?: Date;

  /** The Auth0 login that asks. Not exposed: it identifies the login, not the person. */
  @Column({ type: DataType.STRING, allowNull: false })
  declare sub: string;

  @ForeignKey(() => Player)
  @Field(() => ID, { nullable: true })
  @Column(DataType.UUIDV4)
  declare playerId?: string | null;

  @Field(() => Player, { nullable: true })
  @BelongsTo(() => Player, { foreignKey: "playerId", onDelete: "SET NULL" })
  declare player?: Relation<Player>;

  /** The email Auth0 reported for the login, shown to the approver. */
  @Field(() => String, { nullable: true })
  @Column(DataType.STRING)
  declare email?: string | null;

  /** Auth0 says the login proved `email`. A matching verified email links at once, so a request has one only when it differs from the profile's. */
  @Field(() => Boolean)
  @Default(false)
  @Column({ type: DataType.BOOLEAN, allowNull: false })
  declare emailVerified: CreationOptional<boolean>;

  @Field(() => ProfileClaimRequestStatus)
  @Default(ProfileClaimRequestStatus.PENDING)
  @Column({
    type: DataType.ENUM(...Object.values(ProfileClaimRequestStatus)),
    allowNull: false,
  })
  declare status: CreationOptional<ProfileClaimRequestStatus>;

  @ForeignKey(() => Player)
  @Field(() => ID, { nullable: true })
  @Column(DataType.UUIDV4)
  declare decidedById?: string | null;

  @BelongsTo(() => Player, { foreignKey: "decidedById", onDelete: "SET NULL" })
  declare decidedBy?: Relation<Player>;

  @Field(() => Date, { nullable: true })
  @Column(DataType.DATE)
  declare decidedAt?: Date | null;
}
