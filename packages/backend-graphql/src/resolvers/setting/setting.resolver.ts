import { AdminSetting, AdminSettingUpdateInput, Player } from "@badman/backend-database";
import { Args, Mutation, Query, Resolver } from "@nestjs/graphql";
import { User } from "@badman/backend-authorization";
import { Logger, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { Sequelize } from "sequelize-typescript";
import { toCalendarDate } from "@badman/utils";

const SETTING_PERMISSIONS: Record<string, string[]> = {
  enrollment: ["change:enrollment"],
  movingEncounters: ["change-any:encounter"],
};

/**
 * The setting dates are calendar days (`date` columns). Clients send the
 * picked day as an instant, midnight in Brussels, which is the evening before
 * in UTC: store the Brussels calendar date of it, so the day does not shift
 * (BAD-399). A field that is not sent stays out of the update.
 */
function settingDate(
  field: "startDate" | "endDate",
  value: Date | string | null | undefined
): Partial<Record<"startDate" | "endDate", string | null>> {
  if (value === undefined) {
    return {};
  }
  return { [field]: value instanceof Date ? toCalendarDate(value) : value };
}

@Resolver(() => AdminSetting)
export class SettingResolver {
  private readonly logger = new Logger(SettingResolver.name);

  constructor(private _sequelize: Sequelize) {}

  @Query(() => AdminSetting, { nullable: true })
  async adminSetting(@Args("key") key: string): Promise<AdminSetting | null> {
    return AdminSetting.findOne({ where: { key } });
  }

  @Query(() => [AdminSetting])
  async adminSettings(): Promise<AdminSetting[]> {
    return AdminSetting.findAll();
  }

  @Mutation(() => AdminSetting)
  async updateAdminSetting(
    @User() user: Player,
    @Args("data") updateData: AdminSettingUpdateInput
  ) {
    const transaction = await this._sequelize.transaction();
    try {
      const setting = await AdminSetting.findByPk(updateData.id, { transaction });

      if (!setting) {
        throw new NotFoundException(`Setting not found`);
      }

      const requiredPermissions = SETTING_PERMISSIONS[setting.key];
      if (!requiredPermissions) {
        throw new NotFoundException(`No permissions configured for setting "${setting.key}"`);
      }

      if (!(await user.hasAnyPermission(requiredPermissions))) {
        throw new UnauthorizedException(
          `You do not have permission to edit the "${setting.key}" setting`
        );
      }

      const result = await setting.update(
        {
          ...updateData,
          ...settingDate("startDate", updateData.startDate),
          ...settingDate("endDate", updateData.endDate),
        },
        { transaction }
      );

      await transaction.commit();

      return result;
    } catch (error) {
      this.logger.error(error);
      await transaction.rollback();
      throw error;
    }
  }
}
