import { authorizationOutcome } from "@badman/backend-authorization";
import { CalendarController } from "./ical.controller";

describe("CalendarController — declared authorization (BAD-468)", () => {
  it("a team calendar is public", async () => {
    await expect(
      authorizationOutcome(CalendarController, "generateCalendarLink", { http: true })
    ).resolves.toBe("allowed");
  });
});
