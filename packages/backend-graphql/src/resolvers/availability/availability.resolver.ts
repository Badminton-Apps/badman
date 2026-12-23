import { clubOfAvailability, clubOfAvailabilityLocation } from "../location/location.policies";
import {
  Authorize,
  clubClaim,
  globalClaim,
  Permission,
  Public,
} from "@badman/backend-authorization";
import {
  Availability,
  AvailabilityNewInput,
  AvailabilityUpdateInput,
  AvailiblyDayType,
  ExceptionType,
  Location,
} from "@badman/backend-database";
import { Logger, NotFoundException } from "@nestjs/common";
import { Args, ID, Mutation, Parent, Query, ResolveField, Resolver } from "@nestjs/graphql";
import { Sequelize } from "sequelize-typescript";
import { IsUUID } from "@badman/utils";
import { GraphQLError } from "graphql";
import { ErrorCode, ListArgs } from "../../utils";

@Resolver(() => Availability)
export class AvailabilitysResolver {
  private readonly logger = new Logger(AvailabilitysResolver.name);

  constructor(private _sequelize: Sequelize) {}

  @Public()
  @Query(() => Availability)
  async availability(@Args("id", { type: () => ID }) id: string): Promise<Availability | null> {
    return Availability.findByPk(id);
  }

  @Public()
  @Query(() => [Availability])
  async availabilities(
    @Args() listArgs: ListArgs
  ): Promise<{ count: number; rows: Availability[] }> {
    return Availability.findAndCountAll(ListArgs.toFindOptions(listArgs));
  }

  @Public()
  @ResolveField(() => [AvailiblyDayType], { nullable: true })
  async days(@Parent() availability: Availability) {
    return availability.days?.map((day) => ({
      ...day,
      from: day.from ? new Date(day.from) : undefined,
      to: day.to ? new Date(day.to) : undefined,
    }));
  }

  @Public()
  @ResolveField(() => [ExceptionType], { nullable: true })
  async exceptions(@Parent() availability: Availability) {
    // return availability.exceptions and map the start en end as date
    return availability.exceptions
      ?.filter((exception) => exception?.start && exception?.end)
      ?.map((exception) => ({
        ...exception,
        start: new Date(exception.start as Date),
        end: new Date(exception.end as Date),
      }));
  }

  @Authorize(
    clubClaim(Permission.EditLocation, clubOfAvailabilityLocation),
    globalClaim(Permission.EditAnyClub)
  )
  @Mutation(() => Availability)
  async createAvailability(
    @Args("data") newAvailibilityData: AvailabilityNewInput
  ): Promise<Availability> {
    const transaction = await this._sequelize.transaction();
    try {
      const dbLocation = await Location.findByPk(newAvailibilityData.locationId, {
        transaction,
      });

      if (!dbLocation) {
        throw new NotFoundException(`${Location.name}: ${newAvailibilityData.locationId}`);
      }

      const dbAvailability = await Availability.create({ ...newAvailibilityData }, { transaction });

      await transaction.commit();
      return dbAvailability;
    } catch (e) {
      this.logger.warn("rollback", e);
      await transaction.rollback();
      throw e;
    }
  }

  @Authorize(
    clubClaim(Permission.EditLocation, clubOfAvailability),
    globalClaim(Permission.EditAnyClub)
  )
  @Mutation(() => Availability)
  async updateAvailability(
    @Args("data") updateAvailibilityData: AvailabilityUpdateInput
  ): Promise<Availability> {
    const transaction = await this._sequelize.transaction();
    try {
      const dbAvailability = await Availability.findByPk(updateAvailibilityData.id, {
        include: [
          {
            required: true,
            model: Location,
          },
        ],
        transaction,
      });

      if (!dbAvailability) {
        throw new NotFoundException(`${Availability.name}: ${updateAvailibilityData.id}`);
      }

      // An availability may move to another location of the same club only (BAD-469).
      const locationId = updateAvailibilityData.locationId;
      if (locationId !== undefined && locationId !== dbAvailability.locationId) {
        const location =
          locationId && IsUUID(locationId)
            ? await Location.findByPk(locationId, { attributes: ["id", "clubId"], transaction })
            : null;
        if (!location || location.clubId !== dbAvailability.location?.clubId) {
          throw new GraphQLError("The location must belong to the same club", {
            extensions: { code: ErrorCode.BAD_USER_INPUT, field: "locationId" },
          });
        }
      }

      // make sure end dates are filled in
      for (const exception of updateAvailibilityData.exceptions ?? []) {
        if (!exception.end && exception.start) {
          exception.end = exception.start;
        }

        if (exception.end && !exception.start) {
          exception.start = exception.end;
        }
      }

      await dbAvailability.update(
        { ...dbAvailability.toJSON(), ...updateAvailibilityData },
        { transaction }
      );

      await transaction.commit();
      return dbAvailability;
    } catch (e) {
      this.logger.warn("rollback", e);
      await transaction.rollback();
      throw e;
    }
  }
}
