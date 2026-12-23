import { SecurityType } from "@badman/utils";
import { Field, ID, InputType, ObjectType, OmitType, PartialType, PickType } from "@nestjs/graphql";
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
} from "sequelize";
import {
  BelongsTo,
  BelongsToMany,
  Column,
  DataType,
  Default,
  Index,
  IsUUID,
  Model,
  PrimaryKey,
  Table,
} from "sequelize-typescript";
import { Club } from "../club.model";
import { EventCompetition, EventTournament } from "../event";
import { Player } from "../player.model";
import { Team } from "../team.model";
import { RoleClaimMembership } from "./claim-role-membership.model";
import { Claim, ClaimUpdateInput } from "./claim.model";
import { PlayerRoleMembership } from "./role-player-membership.model";
import { Relation } from "../../wrapper";

@Table({
  timestamps: true,
  schema: "security",
})
@ObjectType({ description: "A Role" })
export class Role extends Model {
  constructor(values?: Partial<Role>, options?: BuildOptions) {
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

  @Index
  @Field(() => String, { nullable: true })
  @Column(DataType.STRING)
  name?: string;

  @Index
  @Field(() => String, { nullable: true })
  @Column(DataType.STRING)
  description?: string;

  @Field(() => Boolean)
  @Column(DataType.BOOLEAN)
  locked?: boolean;

  @BelongsToMany(() => Claim, () => RoleClaimMembership)
  claims?: (Claim & { RoleClaimMembership: RoleClaimMembership })[];

  @BelongsToMany(() => Player, () => PlayerRoleMembership)
  players?: (Player & { PlayerClaimMembership?: PlayerRoleMembership })[];

  @BelongsTo(() => Club, {
    foreignKey: "linkId",
    constraints: false,
  })
  club?: Relation<Club>;

  @BelongsTo(() => Team, {
    foreignKey: "linkId",
    constraints: false,
  })
  team?: Relation<Team>;

  @BelongsTo(() => EventCompetition, {
    foreignKey: "linkId",
    constraints: false,
  })
  competition?: Relation<EventCompetition>;

  @BelongsTo(() => EventTournament, {
    foreignKey: "linkId",
    constraints: false,
  })
  tournament?: Relation<EventTournament>;

  @Field(() => ID, { nullable: true })
  @Column(DataType.UUIDV4)
  linkId?: string;

  @Field(() => String, { nullable: true })
  @Column(
    DataType.ENUM(
      SecurityType.GLOBAL,
      SecurityType.CLUB,
      SecurityType.TEAM,
      SecurityType.COMPETITION,
      SecurityType.TOURNAMENT
    )
  )
  linkType?: string;

  // Belongs to many Claim
  getClaims!: BelongsToManyGetAssociationsMixin<Claim>;
  setClaims!: BelongsToManySetAssociationsMixin<Claim, string>;
  addClaims!: BelongsToManyAddAssociationsMixin<Claim, string>;
  addClaim!: BelongsToManyAddAssociationMixin<Claim, string>;
  removeClaim!: BelongsToManyRemoveAssociationMixin<Claim, string>;
  removeClaims!: BelongsToManyRemoveAssociationsMixin<Claim, string>;
  hasClaim!: BelongsToManyHasAssociationMixin<Claim, string>;
  hasClaims!: BelongsToManyHasAssociationsMixin<Claim, string>;
  countClaim!: BelongsToManyCountAssociationsMixin;

  // Belongs to many Player
  getPlayers!: BelongsToManyGetAssociationsMixin<Player>;
  setPlayer!: BelongsToManySetAssociationsMixin<Player, string>;
  setPlayers!: BelongsToManySetAssociationsMixin<Player, string>;
  addPlayers!: BelongsToManyAddAssociationsMixin<Player, string>;
  addPlayer!: BelongsToManyAddAssociationMixin<Player, string>;
  removePlayer!: BelongsToManyRemoveAssociationMixin<Player, string>;
  removePlayers!: BelongsToManyRemoveAssociationsMixin<Player, string>;
  hasPlayer!: BelongsToManyHasAssociationMixin<Player, string>;
  hasPlayers!: BelongsToManyHasAssociationsMixin<Player, string>;
  countPlayer!: BelongsToManyCountAssociationsMixin;

  // Belongs to Club
  getClub!: BelongsToGetAssociationMixin<Club>;
  setClub!: BelongsToSetAssociationMixin<Club, string>;

  // Belongs to Team
  getTeam!: BelongsToGetAssociationMixin<Team>;
  setTeam!: BelongsToSetAssociationMixin<Team, string>;

  // Belongs to EventCompetition
  getCompetition!: BelongsToGetAssociationMixin<EventCompetition>;
  setCompetition!: BelongsToSetAssociationMixin<EventCompetition, string>;

  // Belongs to EventTournament
  getTournament!: BelongsToGetAssociationMixin<EventTournament>;
  setTournament!: BelongsToSetAssociationMixin<EventTournament, string>;
}

/**
 * What a role is linked to is fixed; `relinkRole` changes it (BAD-469). A
 * changed `locked` needs `edit:claims`.
 */
@InputType()
export class RoleUpdateInput extends PartialType(
  PickType(Role, ["id", "name", "description", "locked"] as const),
  InputType
) {
  // Without `claims` the role keeps its claims.
  @Field(() => [ClaimUpdateInput], { nullable: true })
  claims?: Relation<Claim[]>;
}

@InputType()
export class RoleNewInput extends PartialType(
  OmitType(Role, ["createdAt", "updatedAt", "claims", "id"] as const),
  InputType
) {
  @Field(() => [ClaimUpdateInput], { nullable: true })
  claims?: Relation<Claim[]>;
}
