import {
  Authorize,
  loadOnce,
  LoggedIn,
  PolicyContext,
  Public,
  selfPlayer,
  User,
} from "@badman/backend-authorization";
import { IsUUID } from "@badman/utils";
import {
  Club,
  EncounterCompetition,
  EventCompetition,
  EventTournament,
  Notification,
  NotificationUpdateInput,
  Player,
} from "@badman/backend-database";
import { Logger, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { Args, ID, Int, Mutation, Parent, Query, ResolveField, Resolver } from "@nestjs/graphql";
import { Op } from "sequelize";
import { Sequelize } from "sequelize-typescript";
import { ListArgs } from "../../utils";

@Resolver(() => Notification)
export class NotificationResolver {
  private readonly logger = new Logger(NotificationResolver.name);

  constructor(private _sequelize: Sequelize) {}

  @Public()
  @Query(() => Notification, { nullable: true })
  async notification(
    @User() user: Player,
    @Args("id", { type: () => ID }) id: string
  ): Promise<Notification | null> {
    if (!user?.id) {
      return null;
    }
    return await Notification.findOne({ where: { id, sendToId: user.id } });
  }

  @Public()
  @Query(() => [Notification])
  async notifications(@User() user: Player, @Args() listArgs: ListArgs): Promise<Notification[]> {
    if (!user?.id) {
      return [];
    }
    const options = ListArgs.toFindOptions(listArgs);
    // A caller only ever reads their own notifications, whatever the filter asks for.
    options.where = options.where
      ? { [Op.and]: [options.where, { sendToId: user.id }] }
      : { sendToId: user.id };
    const results = await Notification.findAll(options);
    this.logger.debug(
      `[notifications] returned ${results.length} notifications: ${results
        .map(
          (n) =>
            `{id=${n.id} type=${n.type} linkType=${n.linkType} linkId=${n.linkId} read=${n.read}}`
        )
        .join(", ")}`
    );
    return results;
  }

  @Public()
  @ResolveField(() => EncounterCompetition)
  async encounter(@Parent() notification: Notification): Promise<EncounterCompetition> {
    this.logger.debug(
      `[encounter] resolving encounter for notification id=${notification.id} linkType=${notification.linkType} linkId=${notification.linkId}`
    );
    // The encounter of a removed event is hidden, but the notification about it stays (BAD-506).
    const encounter = await notification.getEncounter({ paranoid: false });
    if (!encounter) {
      this.logger.warn(
        `[encounter] no encounter found for notification id=${notification.id} linkId=${notification.linkId}`
      );
    } else {
      this.logger.debug(
        `[encounter] resolved encounterId=${encounter.id} homeTeamId=${encounter.homeTeamId} awayTeamId=${encounter.awayTeamId}`
      );
    }
    return encounter;
  }

  @Public()
  @ResolveField(() => EventCompetition)
  async competition(@Parent() notification: Notification): Promise<EventCompetition> {
    return notification.getCompetition({ paranoid: false });
  }

  @Public()
  @ResolveField(() => EventTournament)
  async tournament(@Parent() notification: Notification): Promise<EventTournament> {
    return notification.getTournament({ paranoid: false });
  }

  @Public()
  @ResolveField(() => Club)
  async club(@Parent() notification: Notification): Promise<Club> {
    return notification.getClub({ paranoid: false });
  }

  @LoggedIn()
  @Mutation(() => Int)
  async markAllNotificationsAsRead(@User() user: Player): Promise<number> {
    if (!user?.id) {
      throw new UnauthorizedException();
    }

    const [count] = await Notification.update(
      { read: true },
      { where: { sendToId: user.id, read: { [Op.ne]: true } } }
    );

    this.logger.log(`[markAllNotificationsAsRead] userId=${user.id} count=${count}`);
    return count;
  }

  /** The recipient marks a notification as read or unread (BAD-469). */
  @Authorize(selfPlayer(recipientOfNotification))
  @Mutation(() => Notification)
  async updateNotification(
    @Args("data") updateNotificationData: NotificationUpdateInput,
    @User() user: Player
  ): Promise<Notification> {
    const transaction = await this._sequelize.transaction();
    try {
      const dbNotification = await Notification.findByPk(updateNotificationData.id);

      if (!dbNotification) {
        throw new NotFoundException(`${Notification.name}: ${updateNotificationData.id}`);
      }

      this.logger.log(
        `[updateNotification] notificationId=${dbNotification.id} type=${dbNotification.type} linkType=${dbNotification.linkType} linkId=${dbNotification.linkId} userId=${user.id}`
      );

      if (updateNotificationData.read != null) {
        await dbNotification.update({ read: updateNotificationData.read }, { transaction });
      }

      // await dbNotification.update(notification, { transaction });
      await transaction.commit();
      return dbNotification;
    } catch (e) {
      this.logger.warn("rollback", e);
      await transaction.rollback();
      throw e;
    }
  }
}

/** The recipient of the notification in `args.data.id`, for `selfPlayer` (BAD-469). */
async function recipientOfNotification(
  args: { data?: { id?: string } },
  context: PolicyContext<unknown>
) {
  const id = args.data?.id;
  if (!id || !IsUUID(id)) return undefined;
  const notification = await loadOnce(context, `Notification:${id}`, async () => {
    const found = await Notification.findByPk(id, { attributes: ["id", "sendToId"] });
    return found ? { sendToId: found.sendToId } : null;
  });
  return notification?.sendToId;
}
