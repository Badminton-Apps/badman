import { testPlayer } from "@badman/backend-authorization";
import { EncounterCompetition } from "@badman/backend-database";
import { commentAuthor } from "./comment.policies";

type Data = { linkType?: string; linkId?: string; clubId?: string };

const can = (data: Data, user?: ReturnType<typeof testPlayer>) =>
  commentAuthor.can({ user, args: { data } as never, loaded: new Map() });

describe("commentAuthor", () => {
  afterEach(() => jest.restoreAllMocks());

  it("refuses an anonymous caller", async () => {
    await expect(can({ linkType: "encounter", linkId: "enc-1", clubId: "club-1" })).resolves.toBe(
      false
    );
  });

  describe("competition", () => {
    const data = { linkType: "competition", linkId: "event-1", clubId: "club-1" };

    it("lets an admin of the commenting club write", async () => {
      await expect(can(data, testPlayer(["club-1_edit:club"]))).resolves.toBe(true);
    });

    it("lets a global club or competition admin write", async () => {
      await expect(can(data, testPlayer(["edit-any:club"]))).resolves.toBe(true);
      await expect(can(data, testPlayer(["edit:competition"]))).resolves.toBe(true);
    });

    it("refuses an admin of another club, and a comment without a club", async () => {
      await expect(can(data, testPlayer(["club-2_edit:club"]))).resolves.toBe(false);
      await expect(
        can({ ...data, clubId: undefined }, testPlayer(["club-1_edit:club"]))
      ).resolves.toBe(false);
    });
  });

  describe("encounterChange", () => {
    const data = { linkType: "encounterChange", linkId: "enc-1", clubId: "club-1" };

    it("needs change:encounter for the commenting club, or change-any:encounter", async () => {
      await expect(can(data, testPlayer(["club-1_change:encounter"]))).resolves.toBe(true);
      await expect(can(data, testPlayer(["change-any:encounter"]))).resolves.toBe(true);
      await expect(can(data, testPlayer(["club-2_change:encounter"]))).resolves.toBe(false);
      await expect(can(data, testPlayer([]))).resolves.toBe(false);
    });
  });

  describe("encounter", () => {
    const data = { linkType: "encounter", linkId: "enc-1", clubId: "club-1" };

    it("needs change:encounter for the commenting club, or change-any:encounter", async () => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(null);

      await expect(can(data, testPlayer(["club-1_change:encounter"]))).resolves.toBe(true);
      await expect(can(data, testPlayer(["change-any:encounter"]))).resolves.toBe(true);
      await expect(can(data, testPlayer(["club-2_change:encounter"]))).resolves.toBe(false);
    });

    it("lets the encounter's game leader write", async () => {
      jest
        .spyOn(EncounterCompetition, "findByPk")
        .mockResolvedValue({ id: "enc-1", gameLeaderId: "leader-1" } as EncounterCompetition);

      await expect(can(data, testPlayer([], "leader-1"))).resolves.toBe(true);
      await expect(can(data, testPlayer([], "someone-else"))).resolves.toBe(false);
    });
  });

  it("refuses an unknown link type", async () => {
    await expect(
      can({ linkType: "club", linkId: "club-1", clubId: "club-1" }, testPlayer(["edit-any:club"]))
    ).resolves.toBe(false);
  });
});
