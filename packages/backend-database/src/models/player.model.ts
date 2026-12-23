import { TeamMembershipType } from "@badman/utils";
import { Field, ID, InputType, Int, ObjectType, OmitType, PartialType } from "@nestjs/graphql";
import {
  BelongsToManyAddAssociationMixin,
  BelongsToManyAddAssociationsMixin,
  BelongsToManyCountAssociationsMixin,
  BelongsToManyGetAssociationsMixin,
  BelongsToManyHasAssociationMixin,
  BelongsToManyHasAssociationsMixin,
  BelongsToManyRemoveAssociationMixin,
  BelongsToManyRemoveAssociationsMixin,
  BelongsToManySetAssociationsMixin,
  CreateOptions,
  CreationOptional,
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
  Op,
} from "sequelize";
import {
  BeforeCreate,
  BeforeSave,
  BelongsToMany,
  Column,
  DataType,
  Default,
  HasMany,
  HasOne,
  Index,
  IsUUID,
  Model,
  PrimaryKey,
  Table,
} from "sequelize-typescript";
import { ClubWithPlayerMembershipType, TeamWithPlayerMembershipType } from "../_interception";
import { playerAccountField, playerDetailsField, playerSubField } from "../player-field-visibility";
import { Slugify } from "../types";
import { Relation } from "../wrapper";
import { ClubPlayerMembership } from "./club-player-membership.model";
import { Club } from "./club.model";
import { Comment } from "./comment.model";
import { EventEntry, Game, GamePlayerMembership } from "./event";
import { Notification, Setting } from "./personal";
import { RankingLastPlace, RankingPlace, RankingPoint } from "./ranking";
import { Claim, PlayerClaimMembership, PlayerRoleMembership, Role } from "./security";
import { TeamPlayerMembership } from "./team-player-membership.model";
import { Team } from "./team.model";

/** A login subject as stored on a player: trimmed, and NULL for an empty or placeholder value. */
export function normaliseLoginSub(sub: string | null | undefined): string | null {
  const trimmed = sub?.trim();
  if (!trimmed || trimmed.toUpperCase() === "N/A") return null;
  return trimmed;
}

@Table({
  timestamps: true,
  // Soft delete (BAD-475): destroy() sets deletedAt, normal queries skip deleted players.
  paranoid: true,
  schema: "public",
})
@ObjectType("Player", { description: "A player is also a logged in user" })
export class Player extends Model<InferAttributes<Player>, InferCreationAttributes<Player>> {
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

  // Who soft deleted the record (BAD-475). No foreign key: like the actor of an audit entry,
  // it stays when that player is removed. Not a GraphQL field, so no input type can set it.
  @Column(DataType.UUIDV4)
  declare deletedById?: string | null;

  @Field(() => String, { nullable: true, middleware: [playerDetailsField] })
  @Column(DataType.STRING)
  email?: string;

  @Field(() => String, { nullable: true, middleware: [playerDetailsField] })
  @Column(DataType.STRING)
  phone?: string;

  @Field(() => String, { nullable: true })
  @Column(DataType.STRING)
  gender?: "M" | "F";

  @Field(() => Date, { nullable: true, middleware: [playerDetailsField] })
  @Column(DataType.DATE)
  birthDate?: Date;

  // One login links one profile that is not deleted (BAD-468, BAD-475). Keep in sync with
  // database/migrations/20261223100100-soft_delete_unique_indexes.js (replaces players_sub_unique_idx).
  @Index({
    name: "players_sub_active_key",
    unique: true,
    where: { sub: { [Op.ne]: null }, deletedAt: null },
  })
  @Field(() => String, { nullable: true, middleware: [playerSubField] })
  @Column(DataType.STRING)
  sub?: string;

  @Field(() => [TeamWithPlayerMembershipType], { nullable: true })
  @HasMany(() => Team, { foreignKey: "captainId", onDelete: "SET NULL" })
  myTeams?: (Team & { TeamPlayerMembership: TeamPlayerMembership })[];

  @HasMany(() => EventEntry, "player1Id")
  entriesP1?: Relation<EventEntry[]>;

  @HasMany(() => EventEntry, "player2Id")
  entriesP2?: Relation<EventEntry[]>;

  @Field(() => [EventEntry], { nullable: true })
  get entries(): CreationOptional<EventEntry[]> {
    return this.entriesP1?.concat(this.entriesP2 ?? []) ?? [];
  }

  @Field(() => String, { nullable: true })
  @Index({ name: "players_name_member_id_active_key", unique: true, where: { deletedAt: null } })
  @Index
  @Column(DataType.STRING)
  firstName?: string;

  @Field(() => String, { nullable: true })
  @Index({ name: "players_name_member_id_active_key", unique: true, where: { deletedAt: null } })
  @Index
  @Column(DataType.STRING)
  lastName?: string;

  @Field(() => String, { nullable: true })
  @Column(DataType.VIRTUAL)
  get fullName(): CreationOptional<string> {
    return `${this.firstName} ${this.lastName}`;
  }

  @Field(() => Boolean, { nullable: true })
  @Default(false)
  @Column(DataType.BOOLEAN)
  competitionPlayer?: boolean;

  @Index({ name: "players_slug_active_key", unique: true, where: { deletedAt: null } })
  @Field(() => String, { nullable: true })
  @Column(DataType.STRING)
  slug?: string;

  @Field(() => String, { nullable: true })
  @Index({ name: "players_name_member_id_active_key", unique: true, where: { deletedAt: null } })
  @Index
  @Column(DataType.STRING)
  memberId?: string;

  @Field(() => [RankingPoint], { nullable: true })
  @HasMany(() => RankingPoint, "playerId")
  rankingPoints?: RankingPoint[];

  @Field(() => [RankingPlace], { nullable: true })
  @HasMany(() => RankingPlace, "playerId")
  rankingPlaces?: Relation<RankingPlace[]>;

  @Field(() => [RankingLastPlace], { nullable: true })
  @HasMany(() => RankingLastPlace, "playerId")
  rankingLastPlaces?: Relation<RankingLastPlace[]>;

  @Field(() => [Comment], { nullable: true })
  @HasMany(() => Comment, "playerId")
  comments?: Relation<Comment[]>;

  @Field(() => [Notification], { nullable: true, middleware: [playerAccountField] })
  @HasMany(() => Notification, "sendToId")
  notifications?: Relation<Notification[]>;

  @Field(() => [TeamWithPlayerMembershipType], { nullable: true })
  @BelongsToMany(() => Team, () => TeamPlayerMembership)
  teams?: (Team & { TeamPlayerMembership: TeamPlayerMembership })[];

  @Field(() => [ClubWithPlayerMembershipType], { nullable: true })
  @BelongsToMany(() => Club, () => ClubPlayerMembership)
  clubs?: (Club & { ClubPlayerMembership: ClubPlayerMembership })[];

  @Field(() => [Game], { nullable: true })
  @BelongsToMany(() => Game, () => GamePlayerMembership)
  games?: (Game & { GamePlayerMembership: GamePlayerMembership })[];

  @Field(() => [Role], { nullable: true, middleware: [playerAccountField] })
  @BelongsToMany(() => Role, () => PlayerRoleMembership)
  roles?: (Role & { PlayerRoleMembership?: PlayerRoleMembership })[];

  @Field(() => [Claim], { nullable: true, middleware: [playerAccountField] })
  @BelongsToMany(() => Claim, () => PlayerClaimMembership)
  claims?: (Claim & { PlayerClaimMembership?: PlayerClaimMembership })[];

  @Field(() => [String], { nullable: true, middleware: [playerAccountField] })
  permissions?: string[];

  @Field(() => Setting, { nullable: true, middleware: [playerAccountField] })
  @HasOne(() => Setting)
  setting?: Relation<Setting>;

  // Has many RankingPoints
  getRankingPoints!: HasManyGetAssociationsMixin<RankingPoint>;
  setRankingPoints!: HasManySetAssociationsMixin<RankingPoint, string>;
  addRankingPoints!: HasManyAddAssociationsMixin<RankingPoint, string>;
  addRankingPoint!: HasManyAddAssociationMixin<RankingPoint, string>;
  removeRankingPoint!: HasManyRemoveAssociationMixin<RankingPoint, string>;
  removeRankingPoints!: HasManyRemoveAssociationsMixin<RankingPoint, string>;
  hasRankingPoint!: HasManyHasAssociationMixin<RankingPoint, string>;
  hasRankingPoints!: HasManyHasAssociationsMixin<RankingPoint, string>;
  countRankingPoints!: HasManyCountAssociationsMixin;

  // Has many RankingPlace
  getRankingPlaces!: HasManyGetAssociationsMixin<RankingPlace>;
  setRankingPlaces!: HasManySetAssociationsMixin<RankingPlace, string>;
  addRankingPlaces!: HasManyAddAssociationsMixin<RankingPlace, string>;
  addRankingPlace!: HasManyAddAssociationMixin<RankingPlace, string>;
  removeRankingPlace!: HasManyRemoveAssociationMixin<RankingPlace, string>;
  removeRankingPlaces!: HasManyRemoveAssociationsMixin<RankingPlace, string>;
  hasRankingPlace!: HasManyHasAssociationMixin<RankingPlace, string>;
  hasRankingPlaces!: HasManyHasAssociationsMixin<RankingPlace, string>;
  countRankingPlaces!: HasManyCountAssociationsMixin;

  // Belongs to many Team
  getTeams!: BelongsToManyGetAssociationsMixin<Team>;
  setTeam!: BelongsToManySetAssociationsMixin<Team, string>;
  addTeams!: BelongsToManyAddAssociationsMixin<Team, string>;
  addTeam!: BelongsToManyAddAssociationMixin<Team, string>;
  removeTeam!: BelongsToManyRemoveAssociationMixin<Team, string>;
  removeTeams!: BelongsToManyRemoveAssociationsMixin<Team, string>;
  hasTeam!: BelongsToManyHasAssociationMixin<Team, string>;
  hasTeams!: BelongsToManyHasAssociationsMixin<Team, string>;
  countTeam!: BelongsToManyCountAssociationsMixin;

  // Belongs to many Game
  getGames!: BelongsToManyGetAssociationsMixin<Game>;
  setGame!: BelongsToManySetAssociationsMixin<Game, string>;
  addGames!: BelongsToManyAddAssociationsMixin<Game, string>;
  addGame!: BelongsToManyAddAssociationMixin<Game, string>;
  removeGame!: BelongsToManyRemoveAssociationMixin<Game, string>;
  removeGames!: BelongsToManyRemoveAssociationsMixin<Game, string>;
  hasGame!: BelongsToManyHasAssociationMixin<Game, string>;
  hasGames!: BelongsToManyHasAssociationsMixin<Game, string>;
  countGame!: BelongsToManyCountAssociationsMixin;

  // Belongs to many Club
  getClubs!: BelongsToManyGetAssociationsMixin<Club>;
  setClubs!: BelongsToManySetAssociationsMixin<Club, string>;
  addClubs!: BelongsToManyAddAssociationsMixin<Club, string>;
  addClub!: BelongsToManyAddAssociationMixin<Club, string>;
  removeClub!: BelongsToManyRemoveAssociationMixin<Club, string>;
  removeClubs!: BelongsToManyRemoveAssociationsMixin<Club, string>;
  hasClub!: BelongsToManyHasAssociationMixin<Club, string>;
  hasClubs!: BelongsToManyHasAssociationsMixin<Club, string>;
  countClub!: BelongsToManyCountAssociationsMixin;

  // Belongs to many Claim
  getClaims!: BelongsToManyGetAssociationsMixin<Claim>;
  setClaim!: BelongsToManySetAssociationsMixin<Claim, string>;
  addClaims!: BelongsToManyAddAssociationsMixin<Claim, string>;
  addClaim!: BelongsToManyAddAssociationMixin<Claim, string>;
  removeClaim!: BelongsToManyRemoveAssociationMixin<Claim, string>;
  removeClaims!: BelongsToManyRemoveAssociationsMixin<Claim, string>;
  hasClaim!: BelongsToManyHasAssociationMixin<Claim, string>;
  hasClaims!: BelongsToManyHasAssociationsMixin<Claim, string>;
  countClaim!: BelongsToManyCountAssociationsMixin;

  // Belongs to many Role
  getRoles!: BelongsToManyGetAssociationsMixin<Role>;
  setRole!: BelongsToManySetAssociationsMixin<Role, string>;
  addRoles!: BelongsToManyAddAssociationsMixin<Role, string>;
  addRole!: BelongsToManyAddAssociationMixin<Role, string>;
  removeRole!: BelongsToManyRemoveAssociationMixin<Role, string>;
  removeRoles!: BelongsToManyRemoveAssociationsMixin<Role, string>;
  hasRole!: BelongsToManyHasAssociationMixin<Role, string>;
  hasRoles!: BelongsToManyHasAssociationsMixin<Role, string>;
  countRole!: BelongsToManyCountAssociationsMixin;

  // Has many RankingLastPlace
  getRankingLastPlaces!: HasManyGetAssociationsMixin<RankingLastPlace>;
  setRankingLastPlaces!: HasManySetAssociationsMixin<RankingLastPlace, string>;
  addRankingLastPlaces!: HasManyAddAssociationsMixin<RankingLastPlace, string>;
  addLastRankingPlace!: HasManyAddAssociationMixin<RankingLastPlace, string>;
  removeLastRankingPlace!: HasManyRemoveAssociationMixin<RankingLastPlace, string>;
  removeRankingLastPlaces!: HasManyRemoveAssociationsMixin<RankingLastPlace, string>;
  hasLastRankingPlace!: HasManyHasAssociationMixin<RankingLastPlace, string>;
  hasRankingLastPlaces!: HasManyHasAssociationsMixin<RankingLastPlace, string>;
  countRankingLastPlaces!: HasManyCountAssociationsMixin;

  // Has one Setting
  getSetting!: HasOneGetAssociationMixin<Setting>;
  setSetting!: HasOneSetAssociationMixin<Setting, string>;

  // Has many Comment
  getComments!: HasManyGetAssociationsMixin<Comment>;
  setComments!: HasManySetAssociationsMixin<Comment, string>;
  addComments!: HasManyAddAssociationsMixin<Comment, string>;
  addComment!: HasManyAddAssociationMixin<Comment, string>;
  removeComment!: HasManyRemoveAssociationMixin<Comment, string>;
  removeComments!: HasManyRemoveAssociationsMixin<Comment, string>;
  hasComment!: HasManyHasAssociationMixin<Comment, string>;
  hasComments!: HasManyHasAssociationsMixin<Comment, string>;
  countComments!: HasManyCountAssociationsMixin;

  // Has many Notification
  getNotifications!: HasManyGetAssociationsMixin<Notification>;
  setNotifications!: HasManySetAssociationsMixin<Notification, string>;
  addNotifications!: HasManyAddAssociationsMixin<Notification, string>;
  addNotification!: HasManyAddAssociationMixin<Notification, string>;
  removeNotification!: HasManyRemoveAssociationMixin<Notification, string>;
  removeNotifications!: HasManyRemoveAssociationsMixin<Notification, string>;
  hasNotification!: HasManyHasAssociationMixin<Notification, string>;
  hasNotifications!: HasManyHasAssociationsMixin<Notification, string>;
  countNotifications!: HasManyCountAssociationsMixin;

  regenerateSlug!: Slugify<Player>;

  /**
   * A profile without a login has `sub` NULL. Older code and the admin player
   * form write placeholders ('', 'N/A'); with the unique index on `sub`
   * (BAD-468) the second placeholder would be refused, so they become NULL.
   */
  @BeforeSave
  static normaliseSub(player: Player) {
    if (!player.changed("sub")) return;
    player.sub = normaliseLoginSub(player.sub) as string;
  }

  @BeforeCreate
  static async forceMemberId(player: Player, options: CreateOptions) {
    if ((player.memberId ?? null) === null) {
      let tries = 0;
      let memberId = "";

      while (tries < 10) {
        memberId = `unknown-${Math.floor(Math.random() * 90000) + 10000}`;
        const result = await Player.findOne({
          where: { memberId },
          transaction: options.transaction,
        });

        if (result === null) {
          break;
        }
        tries++;
      }

      if (memberId === "") {
        throw new Error("Could not generate memberId");
      }

      player.memberId = memberId;
    }
  }

  private _cachedPermissions?: Promise<string[]>;

  async getPermissions(): Promise<string[]> {
    if (this._cachedPermissions) {
      return this._cachedPermissions;
    }

    this._cachedPermissions = (async () => {
      let claims = (await this.getClaims()).map((r) => r.name);
      const roles = await this.getRoles({
        include: [Claim],
      });
      claims = [
        ...claims,
        ...roles.map((r) => r?.claims?.map((c) => `${r.linkId}_${c.name}`)).flat(),
      ].filter((x) => x !== null && x !== undefined);

      return claims as string[];
    })();

    try {
      return await this._cachedPermissions;
    } catch (err) {
      this._cachedPermissions = undefined;
      throw err;
    }
  }

  // Gets the current ranking for a player, in a given system.
  // Prefers the last ranking place if available, otherwise uses the ranking place.
  async getCurrentRanking(system: string): Promise<RankingPlace | RankingLastPlace | null> {
    // Load last places if not loaded
    if (!this.rankingLastPlaces) {
      const places = await this.getRankingLastPlaces();
      this.rankingLastPlaces = places;
    }

    const lastPlacesInRequestedSystem = (this.rankingLastPlaces ?? []).filter(
      (x) => x.systemId === system
    );

    let rankingEntries = [];
    if (lastPlacesInRequestedSystem.length === 0) {
      // Only load ranking places if we don't have any last places
      const places = await this.getRankingPlaces();
      const placesInRequestedSystem = places.filter((x) => x.systemId === system);
      rankingEntries = placesInRequestedSystem;
    } else {
      rankingEntries = lastPlacesInRequestedSystem;
    }

    return (
      rankingEntries.sort(
        (a, b) => (a.rankingDate?.getTime() ?? 0) - (b.rankingDate?.getTime() ?? 0)
      )?.[0] ?? null
    );
  }

  getHighestRanking(system: string, max: number): RankingPlace | null {
    if (!this.rankingPlaces) {
      return null;
    }
    const placesInSystem = this.rankingPlaces.filter((x) => x.systemId === system);

    if (placesInSystem.length <= 0) {
      return {
        single: max,
        double: max,
        mix: max,
      } as RankingPlace;
    }

    return {
      single: placesInSystem.sort((a, b) => (a.single ?? 0) - (b.single ?? 0))?.[0]?.single || max,
      double: placesInSystem.sort((a, b) => (a.double ?? 0) - (b.double ?? 0))?.[0]?.double || max,
      mix: placesInSystem.sort((a, b) => (a.mix ?? 0) - (b.mix ?? 0))?.[0]?.mix || max,
    } as RankingPlace;
  }

  async hasAnyPermission(requiredPermissions: string[]) {
    const claims = await this.getPermissions();
    if (claims === null) {
      return false;
    }

    return requiredPermissions.some((perm) => claims.some((claim) => claim === perm));
  }

  async hasAllPermission(requiredPermissions: string[]) {
    const claims = await this.getPermissions();
    if (claims === null) {
      return false;
    }

    return requiredPermissions.every((perm) => claims.some((claim) => claim === perm));
  }
}

@ObjectType()
export class PagedPlayer {
  @Field(() => Int)
  count?: number;

  @Field(() => [Player])
  rows?: Relation<Player[]>;
}

@InputType()
export class PlayerUpdateInput extends PartialType(
  OmitType(Player, [
    "createdAt",
    "updatedAt",
    "teams",
    "myTeams",
    "clubs",
    "roles",
    "claims",
    "comments",
    "rankingPlaces",
    "rankingPoints",
    "rankingLastPlaces",
    "entries",
    "games",
    "setting",
    "comments",
    "notifications",
  ] as const),
  InputType
) {}

@InputType()
export class PlayerNewInput extends PartialType(
  OmitType(PlayerUpdateInput, ["id"] as const),
  InputType
) {}

@ObjectType()
export class PlayerRankingType extends PartialType(
  OmitType(PlayerUpdateInput, ["sub", "permissions"] as const),
  ObjectType
) {
  @Field(() => Number, { nullable: true })
  single?: number;

  @Field(() => Number, { nullable: true })
  double?: number;

  @Field(() => Number, { nullable: true })
  mix?: number;
}

@InputType()
export class PlayerTeamInput {
  @Field(() => String)
  id!: string;

  @Field(() => String, {
    nullable: true,
    deprecationReason: "Ignored: there is one player list per team (BAD-497).",
  })
  membershipType?: Relation<TeamMembershipType>;
  @Field(() => String, { nullable: true })
  fullName?: Relation<TeamMembershipType>;
}
