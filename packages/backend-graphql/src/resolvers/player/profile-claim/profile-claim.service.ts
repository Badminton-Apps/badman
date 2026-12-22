import {
  Auth0UserinfoService,
  CurrentLogin,
  holds,
  Permission,
} from "@badman/backend-authorization";
import {
  ClubPlayerMembership,
  Player,
  ProfileClaimRequest,
  ProfileClaimRequestStatus,
} from "@badman/backend-database";
import { IsUUID, LoggingAction } from "@badman/utils";
import { Injectable, Logger } from "@nestjs/common";
import { GraphQLError } from "graphql";
import { Op, Transaction, UniqueConstraintError } from "sequelize";
import { Sequelize } from "sequelize-typescript";
import { AuditService } from "@badman/backend-database";
import { activeMembershipWhere, ErrorCode } from "../../../utils";
import { ProfileClaimResult, ProfileClaimStatus } from "./profile-claim.types";

/** How many requests the approval list returns. */
const LIST_LIMIT = 200;

/** Club claim that lets a club admin decide on claims for the club's members. */
export const CLUB_APPROVER_CLAIM = Permission.EditClub;
/** Global claim that lets an admin decide on every claim. */
export const GLOBAL_APPROVER_CLAIM = Permission.EditAnyPlayer;

function badInput(message: string, field: string) {
  return new GraphQLError(message, {
    extensions: { code: ErrorCode.BAD_USER_INPUT, field },
  });
}

function notFound(entity: string, id: string) {
  return new GraphQLError(`${entity} not found`, {
    extensions: { code: ErrorCode.NOT_FOUND, entity, id },
  });
}

function normalisedEmail(email?: string | null) {
  const trimmed = email?.trim().toLowerCase();
  return trimmed ? trimmed : undefined;
}

/** A profile counts as free when no login is set (older rows hold an empty string). */
const FREE_PROFILE = { [Op.or]: [{ sub: { [Op.is]: null } }, { sub: "" }] };

/** Clubs in which the caller holds the approver claim through a club role. */
async function clubsApprovedBy(user: Player) {
  const suffix = `_${CLUB_APPROVER_CLAIM.name}`;
  const permissions = await user.getPermissions();
  return permissions.filter((p) => p.endsWith(suffix)).map((p) => p.slice(0, -suffix.length));
}

/**
 * Links a login to a player profile (specs/041-s4-authorization-hygiene,
 * contracts/graphql-changes.md "Profile claim"): straight away when Auth0
 * reports a verified email equal to the profile's email, otherwise through a
 * request that an admin decides on.
 */
@Injectable()
export class ProfileClaimService {
  private readonly logger = new Logger(ProfileClaimService.name);

  constructor(
    private readonly sequelize: Sequelize,
    private readonly userinfo: Auth0UserinfoService
  ) {}

  async claim(login: CurrentLogin, playerId: string): Promise<ProfileClaimResult> {
    if (login.player) {
      throw badInput("This login is already linked to a profile", "playerId");
    }

    const player = IsUUID(playerId)
      ? await Player.findByPk(playerId, { attributes: ["id", "email", "sub"] })
      : null;
    if (!player) {
      throw notFound("Player", playerId);
    }
    // The same rule as FREE_PROFILE: only null or an empty string is free.
    if (player.sub) {
      throw badInput("This profile is already linked to another login", "playerId");
    }

    const { email, emailVerified } = await this.userinfo.emailOf(login.accessToken);
    const profileEmail = normalisedEmail(player.email);
    if (emailVerified && profileEmail && normalisedEmail(email) === profileEmail) {
      const linked = await this.link(login.sub, playerId, { recordClaim: true });
      this.logger.log(`Profile ${playerId} linked to a login by verified email`);
      return { status: ProfileClaimStatus.LINKED, player: linked };
    }

    const request = await this.pendingRequest(login.sub, playerId, email, emailVerified);
    return { status: ProfileClaimStatus.PENDING, requestId: request.id };
  }

  /** The requests `user` may decide on, newest first. */
  async requestsFor(
    user: Player,
    status: ProfileClaimRequestStatus = ProfileClaimRequestStatus.PENDING
  ): Promise<ProfileClaimRequest[]> {
    const include = [
      {
        model: Player,
        as: "player",
        attributes: ["id", "firstName", "lastName", "memberId", "slug"],
        paranoid: false,
      },
    ];
    const query = {
      include,
      order: [["createdAt", "DESC"]] as [string, string][],
      limit: LIST_LIMIT,
    };

    if (await holds(user, GLOBAL_APPROVER_CLAIM)) {
      return ProfileClaimRequest.findAll({ ...query, where: { status } });
    }

    const clubIds = await clubsApprovedBy(user);
    if (clubIds.length === 0) {
      return [];
    }
    const memberships = await ClubPlayerMembership.findAll({
      attributes: ["playerId"],
      where: { clubId: { [Op.in]: clubIds }, ...activeMembershipWhere(new Date()) },
    });
    const playerIds = [
      ...new Set(memberships.map((m) => m.playerId).filter((id): id is string => !!id)),
    ];
    if (playerIds.length === 0) {
      return [];
    }
    return ProfileClaimRequest.findAll({
      ...query,
      where: { status, playerId: { [Op.in]: playerIds } },
    });
  }

  /**
   * Approves (links the profile) or rejects a pending request. The caller's
   * right to decide is checked by the operation's policy.
   */
  async decide(requestId: string, approve: boolean, decider: Player): Promise<ProfileClaimRequest> {
    if (!IsUUID(requestId)) {
      throw notFound("ProfileClaimRequest", requestId);
    }
    const decided = await this.sequelize.transaction(async (transaction) => {
      // Lock the login before the request row, in the same order as a claim
      // (login, then its requests), so the two cannot deadlock.
      const peek = await ProfileClaimRequest.findByPk(requestId, {
        attributes: ["id", "sub"],
        transaction,
      });
      if (!peek) {
        throw notFound("ProfileClaimRequest", requestId);
      }
      await this.lockLogin(peek.sub, transaction);
      const request = await ProfileClaimRequest.findByPk(requestId, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!request) {
        throw notFound("ProfileClaimRequest", requestId);
      }
      if (request.status !== ProfileClaimRequestStatus.PENDING) {
        throw badInput("This request has already been decided", "id");
      }

      if (approve) {
        if (!request.playerId) {
          throw badInput("The profile of this request no longer exists", "id");
        }
        await this.link(request.sub, request.playerId, { transaction, keepRequestId: request.id });
      }

      const status = approve
        ? ProfileClaimRequestStatus.APPROVED
        : ProfileClaimRequestStatus.REJECTED;
      await request.update(
        {
          status,
          decidedById: decider.id,
          decidedAt: new Date(),
        },
        { transaction }
      );
      await AuditService.record(
        {
          action: LoggingAction.ProfileClaimDecided,
          actorId: decider.id,
          entity: "ProfileClaimRequest",
          id: request.id,
          before: { status: ProfileClaimRequestStatus.PENDING },
          after: { status, playerId: request.playerId, sub: request.sub },
        },
        transaction
      );
      return request;
    });

    this.logger.log(
      `ProfileClaimDecided request=${decided.id} player=${decided.playerId} decidedBy=${decider.id} approved=${approve}`
    );
    return decided;
  }

  /**
   * Serialises everything that links this login, for the rest of the
   * transaction: two claims, or a claim and an approval, cannot both pass the
   * "login has no profile yet" check.
   */
  private async lockLogin(sub: string, transaction: Transaction) {
    await this.sequelize.query("SELECT pg_advisory_xact_lock(hashtext(:key))", {
      replacements: { key: `profile-claim:${sub}` },
      transaction,
    });
  }

  /**
   * Sets the login on a free profile. Refuses when the login already has a
   * profile or someone linked the profile in the meantime. Pending requests
   * that can no longer be approved are closed: the login's other requests,
   * and other logins' requests for this profile. With an outer transaction,
   * the caller holds the login lock already.
   */
  private async link(
    sub: string,
    playerId: string,
    {
      transaction: outer,
      keepRequestId,
      recordClaim = false,
    }: {
      transaction?: Transaction;
      keepRequestId?: string;
      /** Write a `ProfileClaimed` entry: the self-service link. An approval records its decision. */
      recordClaim?: boolean;
    } = {}
  ): Promise<Player> {
    const run = async (transaction: Transaction) => {
      if (!outer) {
        await this.lockLogin(sub, transaction);
      }
      const existing = await Player.findOne({ attributes: ["id"], where: { sub }, transaction });
      if (existing) {
        throw badInput("This login is already linked to a profile", "playerId");
      }

      let updated: number;
      try {
        [updated] = await Player.update(
          { sub },
          { where: { id: playerId, ...FREE_PROFILE }, transaction }
        );
      } catch (error) {
        // The unique index on Players.sub: the login was linked elsewhere.
        if (error instanceof UniqueConstraintError) {
          throw badInput("This login is already linked to a profile", "playerId");
        }
        throw error;
      }
      if (updated === 0) {
        throw badInput("This profile is already linked to another login", "playerId");
      }

      await ProfileClaimRequest.update(
        { status: ProfileClaimRequestStatus.REJECTED, decidedAt: new Date() },
        {
          where: {
            status: ProfileClaimRequestStatus.PENDING,
            [Op.or]: [{ sub }, { playerId }],
            ...(keepRequestId ? { id: { [Op.ne]: keepRequestId } } : {}),
          },
          transaction,
        }
      );

      const player = await Player.findByPk(playerId, { transaction });
      if (!player) {
        throw notFound("Player", playerId);
      }
      if (recordClaim) {
        await AuditService.record(
          {
            action: LoggingAction.ProfileClaimed,
            actorId: player.id,
            entity: "Player",
            id: player.id,
            after: { linkedBy: "verified email", sub },
          },
          transaction
        );
      }
      return player;
    };

    return outer ? run(outer) : this.sequelize.transaction(run);
  }

  /**
   * The login's pending request for this profile, or a new one (one per login,
   * constitution principle III). A pending request for another profile is
   * refused: the login has to wait for that decision.
   */
  private async pendingRequest(
    sub: string,
    playerId: string,
    email: string | undefined,
    emailVerified: boolean
  ) {
    const where = { sub, status: ProfileClaimRequestStatus.PENDING };
    const sameProfile = (request: ProfileClaimRequest) => {
      if (request.playerId !== playerId) {
        throw badInput("This login already has a pending claim for another profile", "playerId");
      }
      return request;
    };

    const existing = await ProfileClaimRequest.findOne({ where });
    if (existing) {
      return sameProfile(existing);
    }
    try {
      return await ProfileClaimRequest.create({
        sub,
        playerId,
        email: email ?? null,
        emailVerified,
      });
    } catch (error) {
      // Two claims at the same time: the partial unique index kept one.
      if (error instanceof UniqueConstraintError) {
        const kept = await ProfileClaimRequest.findOne({ where });
        if (kept) return sameProfile(kept);
      }
      throw error;
    }
  }
}
