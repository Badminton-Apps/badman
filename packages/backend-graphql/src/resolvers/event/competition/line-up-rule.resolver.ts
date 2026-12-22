import { AssemblyValidationService } from "@badman/backend-assembly";
import { Authorize, globalClaim, User } from "@badman/backend-authorization";
import { Player, Rule } from "@badman/backend-database";
import { RuleMeta } from "@badman/backend-validation";
import { Logger } from "@nestjs/common";
import { Args, Field, ID, InputType, Mutation, ObjectType, Query, Resolver } from "@nestjs/graphql";
import { GraphQLError } from "graphql";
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

  constructor(private readonly assemblyService: AssemblyValidationService) {}

  @Authorize(globalClaim("edit:competition"))
  @Query(() => [LineUpRuleObject])
  async lineUpRules(): Promise<LineUpRuleObject[]> {
    const rows = await Rule.findAll({ where: { group: this.assemblyService.group } });
    const byName = new Map(rows.map((r) => [r.name, r]));

    return this.assemblyService
      .registeredRules()
      .map((rule) => toObject(rule, byName.get(rule.name)));
  }

  @Authorize(globalClaim("edit:competition"))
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
    for (const field of ["notBlockingForClubs", "deactivatedForClubs"] as const) {
      for (const clubId of data[field] ?? []) {
        assertUUID(clubId, field);
      }
    }

    const group = this.assemblyService.group;
    const row =
      (await Rule.findOne({ where: { group, name: data.name } })) ??
      (await Rule.create({
        group,
        name: data.name,
        description: registered.description,
        activated: true,
        meta: emptyMeta(),
      }));

    const meta = { ...emptyMeta(), ...((row.meta ?? {}) as Partial<RuleMeta>) };
    const updated = await row.update({
      activated: data.activated ?? row.activated,
      meta: {
        ...meta,
        blocking: data.blocking ?? meta.blocking ?? false,
        notBlockingForClubs: data.notBlockingForClubs ?? meta.notBlockingForClubs ?? [],
        deactivatedForClubs: data.deactivatedForClubs ?? meta.deactivatedForClubs,
      },
    });

    // The rule settings are cached for a few minutes; this instance picks up the change now.
    await this.assemblyService.clearCache();
    this.logger.log(
      `User ${user.id} changed line-up rule ${data.name}: ${JSON.stringify({
        activated: updated.activated,
        meta: updated.meta,
      })}`
    );

    return toObject(registered, updated);
  }
}

const emptyMeta = (): RuleMeta => ({
  activatedForUsers: [],
  activatedForTeams: [],
  activatedForClubs: [],
  deactivatedForUsers: [],
  deactivatedForTeams: [],
  deactivatedForClubs: [],
  blocking: false,
  notBlockingForClubs: [],
});

function toObject(
  rule: { name: string; description: string; canBlock: boolean },
  row: Rule | undefined
): LineUpRuleObject {
  const meta = { ...emptyMeta(), ...((row?.meta ?? {}) as Partial<RuleMeta>) };
  return {
    name: rule.name,
    description: rule.description,
    activated: row?.activated ?? true,
    blocking: rule.canBlock && meta.blocking === true,
    canBlock: rule.canBlock,
    notBlockingForClubs: meta.notBlockingForClubs ?? [],
    deactivatedForClubs: meta.deactivatedForClubs ?? [],
  };
}
