import {
  Authorize,
  clubClaim,
  globalClaim,
  PolicyContext,
  User,
  Permission,
} from "@badman/backend-authorization";
import {
  Availability,
  Club,
  Location,
  LocationNewInput,
  LocationUpdateInput,
  Player,
} from "@badman/backend-database";
import { Logger, NotFoundException, UnauthorizedException } from "@nestjs/common";
import {
  Args,
  Field,
  Float,
  ID,
  Mutation,
  ObjectType,
  Parent,
  Query,
  ResolveField,
  Resolver,
} from "@nestjs/graphql";
import { Point } from "geojson";
import { Sequelize } from "sequelize-typescript";
import { ErrorCode, ListArgs, assertUUID, loadOnce } from "../../utils";
import { IsUUID, LoggingAction } from "@badman/utils";
import { AuditService } from "@badman/backend-database";

@ObjectType()
export class Coordinates {
  @Field(() => Float)
  latitude?: number;

  @Field(() => Float)
  longitude?: number;
}

@Resolver(() => Location)
export class LocationResolver {
  private readonly logger = new Logger(LocationResolver.name);

  constructor(private _sequelize: Sequelize) {}

  @Query(() => Location)
  async location(@Args("id", { type: () => ID }) id: string): Promise<Location | null> {
    return Location.findByPk(id);
  }

  @Query(() => [Location])
  async locations(@Args() listArgs: ListArgs): Promise<Location[]> {
    return Location.findAll(ListArgs.toFindOptions(listArgs, Location));
  }

  @ResolveField(() => Coordinates, { nullable: true })
  coordinates(@Parent() location: Location): Coordinates | null {
    if (!location.coordinates?.coordinates) {
      return null;
    }

    return {
      latitude: location.coordinates.coordinates[1],
      longitude: location.coordinates.coordinates[0],
    };
  }

  @ResolveField(() => [Availability])
  async availabilities(
    @Parent() location: Location,
    @Args() listArgs: ListArgs
  ): Promise<Availability[]> {
    return location.getAvailabilities(ListArgs.toFindOptions(listArgs));
  }

  @ResolveField(() => Club)
  async club(@Parent() location: Location): Promise<Club> {
    return location.getClub();
  }

  @Mutation(() => Location)
  async createLocation(
    @Args("data") newLocationData: LocationNewInput,
    @User() user: Player
  ): Promise<Location> {
    const userId = user?.id ?? null;
    const clubId = newLocationData.clubId;
    try {
      assertUUID(clubId as string, "clubId", { userId });
    } catch (e) {
      this.logger.warn({ code: ErrorCode.BAD_USER_INPUT, field: "clubId", value: clubId, userId });
      throw e;
    }

    const transaction = await this._sequelize.transaction();
    try {
      const dbClub = await Club.findByPk(newLocationData.clubId, {
        transaction,
      });

      if (!dbClub) {
        throw new NotFoundException(`${Club.name}: ${newLocationData.clubId}`);
      }

      if (!(await user.hasAnyPermission([`${dbClub.id}_edit:location`, "edit-any:club"]))) {
        throw new UnauthorizedException(`You do not have permission to add a location`);
      }

      const dbLocation = await Location.create(
        {
          ...newLocationData,
          coordinates: newLocationData.coordinates
            ? ({
                type: "Point",
                coordinates: [
                  newLocationData.coordinates.longitude,
                  newLocationData.coordinates.latitude,
                ],
              } as Point)
            : undefined,
        },
        { transaction }
      );

      await transaction.commit();
      return dbLocation;
    } catch (e) {
      this.logger.warn("rollback", e);
      await transaction.rollback();
      throw e;
    }
  }

  /** The club a location belongs to stays (BAD-469). */
  @Authorize(
    clubClaim(Permission.EditLocation, clubOfLocation),
    globalClaim(Permission.EditAnyClub)
  )
  @Mutation(() => Location)
  async updateLocation(@Args("data") updateLocationData: LocationUpdateInput): Promise<Location> {
    const transaction = await this._sequelize.transaction();
    try {
      const dbLocation = await Location.findByPk(updateLocationData.id);

      if (!dbLocation) {
        throw new NotFoundException(`${Location.name}: ${updateLocationData.id}`);
      }

      await dbLocation.update(
        {
          ...dbLocation.toJSON(),
          ...updateLocationData,
          coordinates: updateLocationData.coordinates
            ? ({
                type: "Point",
                coordinates: [
                  updateLocationData.coordinates.longitude,
                  updateLocationData.coordinates.latitude,
                ],
              } as Point)
            : undefined,
        },
        { transaction }
      );

      // await dbLocation.update(location, { transaction });
      await transaction.commit();
      return dbLocation;
    } catch (e) {
      this.logger.warn("rollback", e);
      await transaction.rollback();
      throw e;
    }
  }

  @Mutation(() => Boolean)
  async removeLocation(
    @Args("id", { type: () => ID }) id: string,
    @User() user: Player
  ): Promise<boolean> {
    const transaction = await this._sequelize.transaction();
    try {
      const dbLocation = await Location.findByPk(id, { transaction });

      if (!dbLocation) {
        throw new NotFoundException(`${Location.name}: ${id}`);
      }

      if (!(await user.hasAnyPermission([`${dbLocation.clubId}_edit:location`, "edit-any:club"]))) {
        throw new UnauthorizedException(`You do not have permission to delete a location`);
      }

      await dbLocation.destroy({ transaction });
      await AuditService.record(
        {
          action: LoggingAction.RecordDeleted,
          actorId: user.id,
          entity: "Location",
          id: dbLocation.id,
          before: { name: dbLocation.name, clubId: dbLocation.clubId },
        },
        transaction
      );
      await transaction.commit();
      return true;
    } catch (e) {
      this.logger.warn("rollback", e);
      await transaction.rollback();
      throw e;
    }
  }
}

/** The stored club of the location in `args.data.id` (BAD-469). */
async function clubOfLocation(args: { data?: { id?: string } }, context: PolicyContext<unknown>) {
  const id = args.data?.id;
  if (!id || !IsUUID(id)) return undefined;
  const location = await loadOnce(context.loaded, `Location:${id}`, async () => {
    const found = await Location.findByPk(id, { attributes: ["id", "clubId"] });
    return found ? { clubId: found.clubId } : null;
  });
  return location?.clubId;
}
