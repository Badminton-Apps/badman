import { loadOnce, PolicyContext } from "@badman/backend-authorization";
import { Availability, Location } from "@badman/backend-database";
import { IsUUID } from "@badman/utils";

/**
 * Scopes for location and availability policies: the club is always the one
 * stored on the location, except when a location is created for a club.
 */

/** The club a location is created for: `args.data.clubId`. */
export function clubOfNewLocation(args: { data?: { clubId?: string } }) {
  return args.data?.clubId;
}

/** The stored club of the location in `args.data.id` (BAD-469). */
export async function clubOfLocation(
  args: { data?: { id?: string } },
  context: PolicyContext<unknown>
) {
  return storedClubOfLocation(args.data?.id, context);
}

/** The stored club of the location in `args.id`. */
export async function clubOfLocationId(args: { id?: string }, context: PolicyContext<unknown>) {
  return storedClubOfLocation(args.id, context);
}

/** The stored club of the location an availability is created for: `args.data.locationId`. */
export async function clubOfAvailabilityLocation(
  args: { data?: { locationId?: string } },
  context: PolicyContext<unknown>
) {
  return storedClubOfLocation(args.data?.locationId, context);
}

/** The stored club of the location of the availability in `args.data.id`. */
export async function clubOfAvailability(
  args: { data?: { id?: string } },
  context: PolicyContext<unknown>
) {
  const id = args.data?.id;
  if (!id || !IsUUID(id)) return undefined;
  const availability = await loadOnce(context, `Availability:${id}`, async () => {
    const found = await Availability.findByPk(id, { attributes: ["id", "locationId"] });
    return found ? { locationId: found.locationId } : null;
  });
  return storedClubOfLocation(availability?.locationId, context);
}

async function storedClubOfLocation(id: string | undefined, context: PolicyContext<unknown>) {
  if (!id || !IsUUID(id)) return undefined;
  const location = await loadOnce(context, `Location:${id}`, async () => {
    const found = await Location.findByPk(id, { attributes: ["id", "clubId"] });
    return found ? { clubId: found.clubId } : null;
  });
  return location?.clubId;
}
