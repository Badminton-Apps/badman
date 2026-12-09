import { ClubMembershipType } from "@badman/utils";
import { Field, ID, InputType, ObjectType, OmitType, PartialType } from "@nestjs/graphql";
import {
  BelongsToGetAssociationMixin,
  BelongsToSetAssociationMixin,
  CreationOptional,
  InferAttributes,
  InferCreationAttributes,
} from "sequelize";
import {
  AllowNull,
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
  Unique,
} from "sequelize-typescript";
import { Relation } from "../wrapper";
import { Club } from "./club.model";
import { Player } from "./player.model";

@Table({
  schema: "public",
})
@ObjectType({ description: "A ClubPlayerMembership" })
export class ClubPlayerMembership extends Model<
  InferAttributes<ClubPlayerMembership>,
  InferCreationAttributes<ClubPlayerMembership>
> {
  @Field(() => ID)
  @Default(DataType.UUIDV4)
  @IsUUID(4)
  @PrimaryKey
  @Column(DataType.UUIDV4)
  declare id: CreationOptional<string>;

  @ForeignKey(() => Player)
  @AllowNull(false)
  @Index("player_club_index")
  @Field(() => ID, { nullable: true })
  @Column(DataType.UUIDV4)
  declare playerId?: string;

  @ForeignKey(() => Club)
  @AllowNull(false)
  @Index("player_club_index")
  // S2 (BAD-412): keep in sync with database/migrations/20261130100000-add_s2_missing_indexes.js
  @Index("club_player_memberships_club_idx")
  @Field(() => ID, { nullable: true })
  @Column(DataType.UUIDV4)
  declare clubId?: string;

  @BelongsTo(() => Club, "clubId")
  declare club?: Relation<Club>;

  @BelongsTo(() => Player, "playerId")
  declare player?: Relation<Player>;

  @Field(() => Date, { nullable: true })
  @Column(DataType.DATE)
  declare end?: Date | null;

  @Default(false)
  @Field(() => Boolean)
  @Column(DataType.BOOLEAN)
  declare confirmed?: boolean;

  @Default(true)
  @Field(() => Boolean)
  @Column(DataType.VIRTUAL(DataType.BOOLEAN)) //[Sequelize.literal('start < now() AND (end IS NULL OR end > now())')]
  get active() {
    return this.isActiveFrom(new Date());
  }

  isActiveFrom(date: Date, shouldBeConfirmed = true) {
    if (shouldBeConfirmed && !this.confirmed) {
      return false;
    }
    return this.start <= date && (!this.end || this.end > date);
  }

  @Default(ClubMembershipType.NORMAL)
  @Field(() => String, { nullable: true })
  @Column(DataType.ENUM(...Object.keys(ClubMembershipType)))
  declare membershipType?: Relation<ClubMembershipType>;

  // Below is a hacky way to make the Unique across FK's + start
  // issue: (https://github.com/sequelize/sequelize/issues/12988)
  @Unique("ClubPlayerMemberships_playerId_clubId_unique")
  @AllowNull(false)
  @Field(() => Date, { defaultValue: new Date() })
  @Column(DataType.DATE)
  declare start: Date;

  // Belongs to Club
  declare getClub: BelongsToGetAssociationMixin<Club>;
  declare setClub: BelongsToSetAssociationMixin<Club, string>;

  // Belongs to Player
  declare getPlayer: BelongsToGetAssociationMixin<Player>;
  declare setPlayer: BelongsToSetAssociationMixin<Player, string>;
}

/**
 * The memberships a player may play competition for at `at` (C925, C950):
 * only memberships Badminton Vlaanderen confirmed count, the transfers and
 * loans on its own list (BAD-400). A loaned player plays for the borrowing
 * club only (C950 art. 2; S1-V7), so a confirmed loan replaces the other
 * memberships. Used by the enrollment and line-up checks (BAD-460).
 */
export function membershipsToPlayFor<T extends ClubPlayerMembership>(
  memberships: T[],
  at: Date
): T[] {
  const active = memberships.filter((m) => m.isActiveFrom(at));
  const loans = active.filter((m) => m.membershipType === ClubMembershipType.LOAN);
  return loans.length > 0 ? loans : active;
}

@InputType()
export class ClubPlayerMembershipUpdateInput extends PartialType(
  OmitType(ClubPlayerMembership, ["createdAt", "updatedAt"] as const),
  InputType
) {}

@InputType()
export class ClubPlayerMembershipNewInput extends PartialType(
  OmitType(ClubPlayerMembershipUpdateInput, ["id"] as const),
  InputType
) {}
