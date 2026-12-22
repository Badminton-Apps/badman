import {
  GamePlayerMembershipType,
  HIDDEN_PLAYER_SUB,
  Player,
  PlayerRankingType,
  PlayerWithClubMembershipType,
  PlayerWithTeamMembershipType,
} from "@badman/backend-database";
import { PointsService, RankingSystemService } from "@badman/backend-ranking";
import { ApolloDriver } from "@nestjs/apollo";
import { INestApplication } from "@nestjs/common";
import { GraphQLModule, GraphQLSchemaHost, Query, Resolver } from "@nestjs/graphql";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { graphql, GraphQLSchema } from "graphql";
import { Sequelize } from "sequelize-typescript";
import { NotificationResolver } from "../notification/notification.resolver";
import { PlayerAssociationService } from "./player-association.service";
import { PlayerTeamsLoaderService } from "../../loaders";
import { PlayersResolver } from "./player.resolver";

const PLAYER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const ADMIN_ID = "33333333-3333-4333-8333-333333333333";

const BIRTH_DATE = new Date("2010-05-04T00:00:00.000Z");

const playerRow = () => ({
  id: PLAYER_ID,
  firstName: "Jan",
  lastName: "Janssens",
  email: "jan@example.com",
  phone: "0470 00 00 00",
  birthDate: BIRTH_DATE,
  sub: "auth0|jan",
  getClaims: jest.fn().mockResolvedValue([{ id: "claim-1", name: "edit:club" }]),
  getRoles: jest.fn().mockResolvedValue([{ id: "role-1", name: "Admin", locked: false }]),
  getPermissions: jest.fn().mockResolvedValue(["club-1_edit:club"]),
  // Push subscriptions live on the setting, so they follow its visibility.
  getSetting: jest.fn().mockResolvedValue({ id: "setting-1", language: "nl_BE" }),
});

/** Stand-ins for the resolvers that return player data as another GraphQL type. */
@Resolver()
class PlayerShapesResolver {
  @Query(() => PlayerWithTeamMembershipType)
  teamPlayer() {
    return playerRow();
  }

  @Query(() => PlayerWithClubMembershipType)
  clubPlayer() {
    return playerRow();
  }

  @Query(() => GamePlayerMembershipType)
  gamePlayer() {
    return playerRow();
  }

  @Query(() => PlayerRankingType)
  rankingPlayer() {
    return playerRow();
  }

  // The shapes the game and assembly resolvers build by spreading toJSON() (BAD-470): the
  // membership carries its own id, which the player's id must override.
  @Query(() => GamePlayerMembershipType)
  gamePlayerSpread() {
    const membership = { id: "membership-1", gameId: "game-1", playerId: PLAYER_ID, team: 1 };
    return { ...membership, ...playerRow(), single: 5, double: 5, mix: 5 };
  }

  @Query(() => PlayerRankingType)
  rankingPlayerSpread() {
    return { ...playerRow(), single: 5, double: 6, mix: 7 };
  }
}

const viewer = (id: string, permissions: string[] = []) => ({
  id,
  hasAnyPermission: jest.fn(async (required: string[]) =>
    required.some((permission) => permissions.includes(permission))
  ),
});

const viewers = {
  anonymous: () => undefined,
  "a login without a player": () => ({ sub: "auth0|nobody" }),
  "another player": () => viewer(OTHER_ID),
  "the player": () => viewer(PLAYER_ID),
} as const;

describe("protected player fields", () => {
  let app: INestApplication;
  let schema: GraphQLSchema;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [
        GraphQLModule.forRoot({
          driver: ApolloDriver,
          autoSchemaFile: true,
          context: ({ req }: { req: unknown }) => ({ req }),
        }),
      ],
      providers: [
        PlayersResolver,
        PlayerShapesResolver,
        NotificationResolver,
        { provide: Sequelize, useValue: {} },
        { provide: PointsService, useValue: {} },
        { provide: RankingSystemService, useValue: {} },
        { provide: PlayerAssociationService, useValue: {} },
        { provide: PlayerTeamsLoaderService, useValue: {} },
      ],
    }).compile();

    app = module.createNestApplication(new FastifyAdapter());
    await app.init();
    schema = app.get(GraphQLSchemaHost).schema;
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.spyOn(Player, "findOne").mockImplementation(async () => playerRow() as unknown as Player);
  });

  afterEach(() => jest.restoreAllMocks());

  const run = async (source: string, user: unknown) => {
    const result = await graphql({ schema, source, contextValue: { req: { user } } });
    expect(result.errors).toBeUndefined();
    return result.data as Record<string, Record<string, unknown>>;
  };

  const detailPaths = [
    ["Player", `{ row: player(id: "${PLAYER_ID}") { id firstName email phone birthDate } }`],
    ["team roster", `{ row: teamPlayer { id firstName email phone birthDate } }`],
    ["club members", `{ row: clubPlayer { id firstName email phone birthDate } }`],
    ["game players", `{ row: gamePlayer { id firstName email phone birthDate } }`],
    ["validation output", `{ row: rankingPlayer { id firstName email phone birthDate } }`],
    [
      "game players as the game resolver spreads them",
      `{ row: gamePlayerSpread { id firstName email phone birthDate } }`,
    ],
    [
      "line-up players as the assembly resolver spreads them",
      `{ row: rankingPlayerSpread { id firstName email phone birthDate } }`,
    ],
  ] as const;

  describe.each(detailPaths)("e-mail, phone and birth date through %s", (_path, query) => {
    it.each(["anonymous", "a login without a player", "another player"] as const)(
      "are hidden for %s",
      async (who) => {
        const { row } = await run(query, viewers[who]());

        expect(row).toEqual({
          id: PLAYER_ID,
          firstName: "Jan",
          email: null,
          phone: null,
          birthDate: null,
        });
      }
    );

    it("are returned to the player", async () => {
      const { row } = await run(query, viewers["the player"]());

      expect(row).toMatchObject({
        email: "jan@example.com",
        phone: "0470 00 00 00",
        birthDate: BIRTH_DATE.toISOString(),
      });
    });

    it.each(["details-any:player"])("are returned to an admin with %s", async (permission) => {
      const { row } = await run(query, viewer(ADMIN_ID, [permission]));

      expect(row).toMatchObject({
        email: "jan@example.com",
        phone: "0470 00 00 00",
        birthDate: BIRTH_DATE.toISOString(),
      });
    });

    it("are hidden for an admin with an unrelated permission", async () => {
      const { row } = await run(query, viewer(ADMIN_ID, ["edit:claims", "edit-any:player"]));

      expect(row).toMatchObject({ email: null, phone: null, birthDate: null });
    });
  });

  const subPaths = [
    ["Player", `{ row: player(id: "${PLAYER_ID}") { sub } }`],
    ["team roster", `{ row: teamPlayer { sub } }`],
    ["club members", `{ row: clubPlayer { sub } }`],
    ["game players", `{ row: gamePlayer { sub } }`],
  ] as const;

  describe.each(subPaths)("login id through %s", (_path, query) => {
    it.each(["anonymous", "a login without a player", "another player"] as const)(
      "is replaced by a placeholder for %s",
      async (who) => {
        const { row } = await run(query, viewers[who]());

        expect(row["sub"]).toBe(HIDDEN_PLAYER_SUB);
      }
    );

    it("is returned to the player", async () => {
      const { row } = await run(query, viewers["the player"]());

      expect(row["sub"]).toBe("auth0|jan");
    });

    it.each(["edit-any:player"])("is returned to an admin with %s", async (permission) => {
      const { row } = await run(query, viewer(ADMIN_ID, [permission]));

      expect(row["sub"]).toBe("auth0|jan");
    });
  });

  it("keeps an unlinked profile recognisable: no login id, no placeholder", async () => {
    jest
      .spyOn(Player, "findOne")
      .mockResolvedValue({ ...playerRow(), sub: null } as unknown as Player);

    const { row } = await run(`{ row: player(id: "${PLAYER_ID}") { sub } }`, undefined);

    expect(row["sub"]).toBeNull();
  });

  describe("notifications on a player", () => {
    const query = `{ row: player(id: "${PLAYER_ID}") { notifications { id } } }`;

    it.each(["anonymous", "a login without a player"] as const)("are empty for %s", async (who) => {
      const { row } = await run(query, viewers[who]());

      expect(row["notifications"]).toEqual([]);
    });

    it("are the caller's own, never the viewed player's", async () => {
      const caller = {
        ...viewer(OTHER_ID),
        getNotifications: jest.fn().mockResolvedValue([{ id: "mine" }]),
      };

      const { row } = await run(query, caller);

      expect(row["notifications"]).toEqual([{ id: "mine" }]);
    });
  });

  it("answers a notification the caller may not read with null, not with an error", async () => {
    const data = await run(`{ row: notification(id: "${OTHER_ID}") { id } }`, undefined);

    expect(data["row"]).toBeNull();
  });

  describe("rights, roles and settings of a player", () => {
    const query = `{
      row: player(id: "${PLAYER_ID}") {
        id
        claims { id name }
        roles { id name }
        permissions
        setting { id language }
      }
    }`;

    it.each(["anonymous", "a login without a player", "another player"] as const)(
      "are hidden for %s, without reading them",
      async (who) => {
        const row = playerRow();
        jest.spyOn(Player, "findOne").mockResolvedValue(row as unknown as Player);

        const data = await run(query, viewers[who]());

        expect(data["row"]).toEqual({
          id: PLAYER_ID,
          claims: null,
          roles: null,
          permissions: null,
          setting: null,
        });
        expect(row.getClaims).not.toHaveBeenCalled();
        expect(row.getRoles).not.toHaveBeenCalled();
        expect(row.getPermissions).not.toHaveBeenCalled();
        expect(row.getSetting).not.toHaveBeenCalled();
      }
    );

    it("are hidden for an admin without edit:claims", async () => {
      const { row } = await run(query, viewer(ADMIN_ID, ["details-any:player", "edit-any:player"]));

      expect(row).toMatchObject({ claims: null, roles: null, permissions: null, setting: null });
    });

    it.each([
      ["the player", () => viewers["the player"]()],
      ["an admin with edit:claims", () => viewer(ADMIN_ID, ["edit:claims"])],
    ])("are returned to %s", async (_who, user) => {
      const { row } = await run(query, user());

      expect(row).toEqual({
        id: PLAYER_ID,
        claims: [{ id: "claim-1", name: "edit:club" }],
        roles: [{ id: "role-1", name: "Admin" }],
        permissions: ["club-1_edit:club"],
        setting: { id: "setting-1", language: "nl_BE" },
      });
    });
  });
});
