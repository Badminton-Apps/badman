import { Player } from "@badman/backend-database";
import { Test } from "@nestjs/testing";
import { PlayerLoaderService } from "../../loaders";
import { EntryCompetitionPlayersResolver } from "./entry.resolver";

/**
 * The players of an entry's line-up (`meta.competition.players`) resolve their
 * player through the request's player loader (BAD-415, S2 research B2): a club
 * page with 29 teams asked for each of about 120 players separately.
 */
describe("EntryCompetitionPlayersResolver", () => {
  it("loads the player through the request loader", async () => {
    const load = jest.fn().mockResolvedValue({ id: "p1" });
    const findByPk = jest.spyOn(Player, "findByPk");
    const module = await Test.createTestingModule({
      providers: [
        EntryCompetitionPlayersResolver,
        { provide: PlayerLoaderService, useValue: { load } },
      ],
    }).compile();

    const result = await module.get(EntryCompetitionPlayersResolver).player({ id: "p1" } as never);

    expect(result).toEqual({ id: "p1" });
    expect(load).toHaveBeenCalledWith("p1");
    expect(findByPk).not.toHaveBeenCalled();
  });
});
