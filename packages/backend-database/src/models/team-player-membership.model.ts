import { TeamMembershipType, TeamPlayerAddedVia } from "@badman/utils";
import { Field, ID, ObjectType } from "@nestjs/graphql";
import { BuildOptions } from "sequelize";
import {
  AllowNull,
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
import { Player } from "./player.model";
import { Team } from "./team.model";

@Table({
  schema: "public",
})
@ObjectType()
export class TeamPlayerMembership extends Model {
  constructor(values?: Partial<TeamPlayerMembership>, options?: BuildOptions) {
    super(values, options);
  }

  @Default(DataType.UUIDV4)
  @IsUUID(4)
  @PrimaryKey
  @Field(() => ID)
  @Column(DataType.UUIDV4)
  override id!: string;

  @ForeignKey(() => Player)
  @AllowNull(false)
  @Index("player_team_index")
  // BAD-497: a player is on a team's list once; keep in sync with
  // database/migrations/20261223110100-team_player_unique.js
  @Index({ name: "team_player_memberships_player_team_key", unique: true })
  @Field(() => ID, { nullable: true })
  @Column(DataType.UUIDV4)
  playerId?: string;

  @ForeignKey(() => Team)
  @AllowNull(false)
  @Index("player_team_index")
  // S2 (BAD-412): keep in sync with database/migrations/20261130100000-add_s2_missing_indexes.js
  @Index("team_player_memberships_team_idx")
  @Index({ name: "team_player_memberships_player_team_key", unique: true })
  @Field(() => ID, { nullable: true })
  @Column(DataType.UUIDV4)
  teamId?: string;

  @Default(TeamMembershipType.REGULAR)
  @Field(() => String, {
    nullable: true,
    deprecationReason:
      "There is one player list per team; regular and backup are no longer told apart (BAD-497).",
  })
  @Column(DataType.ENUM(...Object.keys(TeamMembershipType)))
  membershipType?: Relation<TeamMembershipType>;

  /**
   * How the player joined the list (BAD-497): put on a line-up, or added by the club. Only a
   * player who joined through a line-up leaves the list again when taken off it.
   * Keep in sync with database/migrations/20261223110000-team_player_added_via.js.
   */
  @Default(TeamPlayerAddedVia.MANUAL)
  @AllowNull(false)
  @Field(() => String, {
    description: "How the player joined the team's list: LINEUP (put on a line-up) or MANUAL.",
  })
  @Column(DataType.ENUM(...Object.values(TeamPlayerAddedVia)))
  addedVia?: Relation<TeamPlayerAddedVia>;

  @Column(DataType.DATE)
  end?: Date;

  // Below is a hacky way to make the Unique across FK's + start
  // issue: (https://github.com/sequelize/sequelize/issues/12988)
  @Unique("TeamPlayerMemberships_teamId_playerId_unique")
  @AllowNull(false)
  @Column(DataType.DATE)
  start?: Date;

  // @AfterCreate
  // static async checkIfPlayerIsInClub(instance: TeamPlayerMembership, options: SaveOptions) {
  //   const team = await Team.findByPk(instance.teamId, {
  //     transaction: options.transaction,
  //   });

  //   if (!team) {
  //     throw new Error('Team not found');
  //   }

  //   const connection = await ClubPlayerMembership.findOne({
  //     order: [['end', 'desc']],
  //     where: { playerId: instance.playerId },
  //     transaction: options.transaction,
  //   });
  //   if (!connection) {
  //     // create new
  //     await new ClubPlayerMembership({
  //       clubId: team.clubId,
  //       playerId: instance.playerId,
  //       start: new Date(),
  //     }).save({ transaction: options.transaction });
  //   } else {
  //     if (connection.clubId !== team.clubId) {
  //       // Terminate last
  //       const now = new Date();
  //       connection.end = now;
  //       connection.save({ transaction: options.transaction });

  //       // Create new
  //       await new ClubPlayerMembership({
  //         clubId: team.clubId,
  //         playerId: instance.playerId,
  //         start: new Date(),
  //       }).save({ transaction: options.transaction });
  //     }
  //   }
  // }

  // @AfterBulkCreate
  // static async checkIfPlayersIsInClub(instances: TeamPlayerMembership[], options: SaveOptions) {
  //   for (const team of instances) {
  //     await this.checkIfPlayerIsInClub(team, options);
  //   }
  // }
}
