import { AssemblyValidationService } from "@badman/backend-assembly";
import { Authorize, globalClaim, User, Permission } from "@badman/backend-authorization";
import { Club, Logging, Player, Rule } from "@badman/backend-database";
import { defaultRuleMeta, ruleMeta } from "@badman/backend-validation";
import { LoggingAction } from "@badman/utils";
import { Logger } from "@nestjs/common";
import { Args, Field, ID, InputType, Mutation, ObjectType, Query, Resolver } from "@nestjs/graphql";
import { GraphQLError } from "graphql";
import { Sequelize } from "sequelize-typescript";
import { assertUUID } from "../../../utils/assert-uuid";
import { ErrorCode } from "../../../utils/error-codes";

@ObjectType("LineUpRule", {
  description:
    "A line-up check and how it applies (BAD-452). A blocking rule refuses a line-up before the start; the others only report their errors.",
})
export class LineUpRuleObject {
  @Field(() => String)
  name!: string;

  @Field(() => String, { description: "The i18n key describing the rule" })
  description!: string;

  @Field(() => Boolean, { description: "The rule runs, for every club unless switched off for it" })
  activated!: boolean;

  @Field(() => Boolean, { description: "The rule's errors refuse the line-up before the start" })
  blocking!: boolean;

  @Field(() => Boolean, { description: "Whether the rule may be made blocking at all" })
  canBlock!: boolean;

  @Field(() => [ID], { description: "Clubs for which a blocking rule only reports its errors" })
  notBlockingForClubs!: string[];

  @Field(() => [ID], { description: "Clubs for which the rule does not run" })
  deactivatedForClubs!: string[];
}

@InputType()
export class UpdateLineUpRuleInput {
  @Field(() => String)
  name!: string;

  @Field(() => Boolean, { nullable: true })
  activated?: boolean;

  @Field(() => Boolean, { nullable: true })
  blocking?: boolean;

  @Field(() => [ID], { nullable: true, description: "Replaces the list" })
  notBlockingForClubs?: string[];

  @Field(() => [ID], { nullable: true, description: "Replaces the list" })
  deactivatedForClubs?: string[];
}

/**
 * Badminton Vlaanderen decides per line-up rule whether it blocks or only reports, and can lift a
 * block or switch a rule off for one club while that club's data is corrected (BAD-452, S4-V1).
 * Every rule starts as reporting only.
 */
@Resolver(() => LineUpRuleObject)
export class LineUpRuleResolver {
  private readonly logger = new Logger(LineUpRuleResolver.name);

  constructor(
    private readonly assemblyService: AssemblyValidationService,
    private readonly sequelize: Sequelize
  ) {}

  @Authorize(globalClaim(Permission.EditCompetition))
  @Query(() => [LineUpRuleObject])
  async lineUpRules(): Promise<LineUpRuleObject[]> {
    const rows = await Rule.findAll({ where: { group: this.assemblyService.group } });
    const byName = new Map(rows.map((r) => [r.name, r]));

    return this.assemblyService
      .registeredRules()
      .map((rule) => toObject(rule, byName.get(rule.name)));
  }

  @Authorize(globalClaim(Permission.EditCompetition))
  @Mutation(() => LineUpRuleObject)
  async updateLineUpRule(
    @User() user: Player,
    @Args("data") data: UpdateLineUpRuleInput
  ): Promise<LineUpRuleObject> {
    const registered = this.assemblyService.registeredRules().find((r) => r.name === data.name);
    if (!registered) {
      throw new GraphQLError(`Line-up rule ${data.name} does not exist`, {
        extensions: { code: ErrorCode.NOT_FOUND, name: data.name },
      });
    }
    if (data.blocking && !registered.canBlock) {
      throw new GraphQLError(`Line-up rule ${data.name} may not block`, {
        extensions: { code: ErrorCode.BAD_USER_INPUT, field: "blocking", value: data.blocking },
      });
    }
    const notBlockingForClubs = await this.existingClubs(
      "notBlockingForClubs",
      data.notBlockingForClubs
    );
    const deactivatedForClubs = await this.existingClubs(
      "deactivatedForClubs",
      data.deactivatedForClubs
    );

    const group = this.assemblyService.group;
    const transaction = await this.sequelize.transaction();
    let updated: Rule;
    try {
      // Locked, so two admins changing the same rule do not overwrite each other's lists.
      const row =
        (await Rule.findOne({
          where: { group, name: data.name },
          transaction,
          lock: transaction.LOCK.UPDATE,
        })) ??
        (await Rule.create(
          {
            group,
            name: data.name,
            description: registered.description,
            activated: true,
            meta: defaultRuleMeta(),
          },
          { transaction }
        ));

      const before = { activated: row.activated, meta: ruleMeta(row) };
      const meta = {
        ...before.meta,
        blocking: data.blocking ?? before.meta.blocking,
        notBlockingForClubs: notBlockingForClubs ?? before.meta.notBlockingForClubs,
        deactivatedForClubs: deactivatedForClubs ?? before.meta.deactivatedForClubs,
      };
      updated = await row.update(
        { activated: data.activated ?? row.activated, meta },
        { transaction }
      );

      await Logging.create(
        {
          action: LoggingAction.LineUpRuleChanged,
          playerId: user.id,
          meta: { rule: data.name, before, after: { activated: updated.activated, meta } },
        },
        { transaction }
      );

      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }

    // The rule settings are cached for a few minutes; this instance picks up the change now.
    await this.assemblyService.clearCache();
    this.logger.log(`User ${user.id} changed line-up rule ${data.name}`);

    return toObject(registered, updated);
  }

  /**
   * The club ids of a list without duplicates, refused with `BAD_USER_INPUT` when one is not a
   * UUID and with `CLUB_NOT_FOUND` (listing them in `clubIds`) when a club does not exist.
   */
  private async existingClubs(
    field: "notBlockingForClubs" | "deactivatedForClubs",
    clubIds: string[] | undefined
  ): Promise<string[] | undefined> {
    if (!clubIds) return undefined;
    const unique = [...new Set(clubIds)];
    for (const clubId of unique) {
      assertUUID(clubId, field);
    }
    if (unique.length === 0) return unique;

    const found = await Club.findAll({ where: { id: unique }, attributes: ["id"] });
    const foundIds = new Set(found.map((club) => club.id.toLowerCase()));
    const missing = unique.filter((id) => !foundIds.has(id.toLowerCase()));
    if (missing.length > 0) {
      throw new GraphQLError(`Clubs not found: ${missing.join(", ")}`, {
        extensions: { code: ErrorCode.CLUB_NOT_FOUND, field, clubIds: missing },
      });
    }
    return unique;
  }
}

function toObject(
  rule: { name: string; description: string; canBlock: boolean },
  row: Rule | undefined
): LineUpRuleObject {
  const meta = ruleMeta(row);
  return {
    name: rule.name,
    description: rule.description,
    activated: row?.activated ?? true,
    blocking: rule.canBlock && meta.blocking === true,
    canBlock: rule.canBlock,
    notBlockingForClubs: meta.notBlockingForClubs,
    deactivatedForClubs: meta.deactivatedForClubs,
  };
}
