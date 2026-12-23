import { AssemblyValidationService } from "@badman/backend-assembly";
import { authorizationOutcome, testPlayer } from "@badman/backend-authorization";
import { Club, Logging, Player, Rule } from "@badman/backend-database";
import { LoggingAction } from "@badman/utils";
import { Test, TestingModule } from "@nestjs/testing";
import { GraphQLError } from "graphql";
import { Sequelize } from "sequelize-typescript";
import { ErrorCode } from "../../../utils/error-codes";
import { LineUpRuleResolver } from "./line-up-rule.resolver";

const CLUB_A = "0b9e1b8e-6f5a-4c3e-9d2a-1f2e3d4c5b6a";
const CLUB_B = "1c8f2a9d-7e6b-4d5c-8a3b-2e1f0d9c8b7a";

describe("LineUpRuleResolver", () => {
  let resolver: LineUpRuleResolver;
  let assemblyService: { group: string; registeredRules: jest.Mock; clearCache: jest.Mock };
  let transaction: { commit: jest.Mock; rollback: jest.Mock; LOCK: { UPDATE: string } };

  const admin = { id: "admin-uuid", fullName: "Admin" } as unknown as Player;

  const row = (name: string, activated: boolean, meta: Record<string, unknown> = {}) => {
    const r = {
      group: "team-assembly",
      name,
      activated,
      meta: {
        activatedForUsers: [],
        activatedForTeams: [],
        activatedForClubs: [],
        deactivatedForUsers: [],
        deactivatedForTeams: [],
        deactivatedForClubs: [],
        ...meta,
      },
    } as unknown as Rule & { update: jest.Mock };
    r.update = jest.fn(async (values: Partial<Rule>) => Object.assign(r, values));
    // Keep the stored meta separate from the update's, like a database row.
    r.meta = JSON.parse(JSON.stringify(r.meta));
    return r;
  };

  beforeEach(async () => {
    assemblyService = {
      group: "team-assembly",
      registeredRules: jest.fn().mockReturnValue([
        {
          name: "PlayerGenderRule",
          description: "all.rules.team-assembly.player-gender",
          canBlock: true,
        },
        {
          name: "IncompleteRule",
          description: "all.rules.team-assembly.incomplete",
          canBlock: false,
        },
      ]),
      clearCache: jest.fn().mockResolvedValue(undefined),
    };
    transaction = {
      commit: jest.fn().mockResolvedValue(undefined),
      rollback: jest.fn().mockResolvedValue(undefined),
      LOCK: { UPDATE: "UPDATE" },
    };
    jest.spyOn(Logging, "create").mockResolvedValue({} as Logging);
    jest
      .spyOn(Club, "findAll")
      .mockImplementation(
        async (options) =>
          ((options?.where as { id: string[] })?.id ?? []).map((id) => ({ id })) as Club[]
      );

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LineUpRuleResolver,
        { provide: AssemblyValidationService, useValue: assemblyService },
        { provide: Sequelize, useValue: { transaction: jest.fn().mockResolvedValue(transaction) } },
      ],
    }).compile();

    resolver = module.get(LineUpRuleResolver);
  });

  afterEach(() => jest.restoreAllMocks());

  const errorOf = async (promise: Promise<unknown>) =>
    (await promise.then(
      () => undefined,
      (e: unknown) => e
    )) as GraphQLError;

  describe("who may call it", () => {
    it.each(["lineUpRules", "updateLineUpRule"] as const)(
      "%s needs edit:competition",
      async (method) => {
        const args = { data: { name: "PlayerGenderRule" } };
        await expect(authorizationOutcome(LineUpRuleResolver, method, { args })).resolves.toBe(
          "UNAUTHENTICATED"
        );
        await expect(
          authorizationOutcome(LineUpRuleResolver, method, {
            args,
            user: testPlayer([`${CLUB_A}_edit:club`]),
          })
        ).resolves.toBe("PERMISSION_DENIED");
        await expect(
          authorizationOutcome(LineUpRuleResolver, method, {
            args,
            user: testPlayer(["edit:competition"]),
          })
        ).resolves.toBe("allowed");
      }
    );
  });

  describe("lineUpRules", () => {
    it("lists every line-up rule with its settings", async () => {
      jest.spyOn(Rule, "findAll").mockResolvedValue([
        row("PlayerGenderRule", true, {
          blocking: true,
          notBlockingForClubs: [CLUB_A],
          deactivatedForClubs: [CLUB_B],
        }),
      ]);

      const rules = await resolver.lineUpRules();

      expect(Rule.findAll).toHaveBeenCalledWith({ where: { group: "team-assembly" } });
      expect(rules).toEqual([
        {
          name: "PlayerGenderRule",
          description: "all.rules.team-assembly.player-gender",
          activated: true,
          blocking: true,
          canBlock: true,
          notBlockingForClubs: [CLUB_A],
          deactivatedForClubs: [CLUB_B],
        },
        {
          name: "IncompleteRule",
          description: "all.rules.team-assembly.incomplete",
          activated: true,
          blocking: false,
          canBlock: false,
          notBlockingForClubs: [],
          deactivatedForClubs: [],
        },
      ]);
    });
  });

  describe("updateLineUpRule", () => {
    it("makes a rule blocking and lifts it for one club, keeping the other settings", async () => {
      const stored = row("PlayerGenderRule", true, { activatedForTeams: ["team-1"] });
      jest.spyOn(Rule, "findOne").mockResolvedValue(stored);

      const result = await resolver.updateLineUpRule(admin, {
        name: "PlayerGenderRule",
        blocking: true,
        notBlockingForClubs: [CLUB_A],
      });

      expect(Rule.findOne).toHaveBeenCalledWith({
        where: { group: "team-assembly", name: "PlayerGenderRule" },
        transaction,
        lock: "UPDATE",
      });
      expect(stored.update).toHaveBeenCalledWith(
        {
          activated: true,
          meta: expect.objectContaining({
            activatedForTeams: ["team-1"],
            blocking: true,
            notBlockingForClubs: [CLUB_A],
            deactivatedForClubs: [],
          }),
        },
        { transaction }
      );
      expect(Logging.create).toHaveBeenCalledWith(
        {
          action: LoggingAction.LineUpRuleChanged,
          playerId: "admin-uuid",
          meta: {
            rule: "PlayerGenderRule",
            before: expect.objectContaining({
              activated: true,
              meta: expect.objectContaining({ blocking: false, notBlockingForClubs: [] }),
            }),
            after: expect.objectContaining({
              activated: true,
              meta: expect.objectContaining({ blocking: true, notBlockingForClubs: [CLUB_A] }),
            }),
          },
        },
        { transaction }
      );
      expect(transaction.commit).toHaveBeenCalled();
      expect(assemblyService.clearCache).toHaveBeenCalled();
      expect(result).toMatchObject({
        name: "PlayerGenderRule",
        blocking: true,
        notBlockingForClubs: [CLUB_A],
      });
    });

    it("switches a rule off for everyone or for one club", async () => {
      const stored = row("PlayerGenderRule", true);
      jest.spyOn(Rule, "findOne").mockResolvedValue(stored);

      await resolver.updateLineUpRule(admin, {
        name: "PlayerGenderRule",
        activated: false,
        deactivatedForClubs: [CLUB_B],
      });

      expect(stored.update).toHaveBeenCalledWith(
        { activated: false, meta: expect.objectContaining({ deactivatedForClubs: [CLUB_B] }) },
        { transaction }
      );
    });

    it("refuses an unknown rule with NOT_FOUND", async () => {
      const findOne = jest.spyOn(Rule, "findOne");

      const error = await errorOf(resolver.updateLineUpRule(admin, { name: "Nope" }));

      expect(error.extensions["code"]).toBe(ErrorCode.NOT_FOUND);
      expect(error.extensions["name"]).toBe("Nope");
      expect(findOne).not.toHaveBeenCalled();
    });

    it("refuses to make a rule blocking that may only report", async () => {
      jest.spyOn(Rule, "findOne").mockResolvedValue(row("IncompleteRule", true));

      const error = await errorOf(
        resolver.updateLineUpRule(admin, { name: "IncompleteRule", blocking: true })
      );

      expect(error.extensions["code"]).toBe(ErrorCode.BAD_USER_INPUT);
      expect(error.extensions["field"]).toBe("blocking");
    });

    it("refuses a club id that is not a UUID", async () => {
      jest.spyOn(Rule, "findOne").mockResolvedValue(row("PlayerGenderRule", true));

      const error = await errorOf(
        resolver.updateLineUpRule(admin, {
          name: "PlayerGenderRule",
          notBlockingForClubs: ["not-a-uuid"],
        })
      );

      expect(error.extensions["code"]).toBe(ErrorCode.BAD_USER_INPUT);
      expect(error.extensions["field"]).toBe("notBlockingForClubs");
    });

    it("creates the row of a registered rule that has none yet", async () => {
      jest.spyOn(Rule, "findOne").mockResolvedValue(null);
      const created = row("PlayerGenderRule", true);
      jest.spyOn(Rule, "create").mockResolvedValue(created);

      await resolver.updateLineUpRule(admin, { name: "PlayerGenderRule", blocking: true });

      expect(Rule.create).toHaveBeenCalledWith(
        expect.objectContaining({
          group: "team-assembly",
          name: "PlayerGenderRule",
          description: "all.rules.team-assembly.player-gender",
          activated: true,
        }),
        { transaction }
      );
      expect(created.update).toHaveBeenCalledWith(
        expect.objectContaining({ meta: expect.objectContaining({ blocking: true }) }),
        { transaction }
      );
    });
    it("removes duplicate clubs", async () => {
      const stored = row("PlayerGenderRule", true);
      jest.spyOn(Rule, "findOne").mockResolvedValue(stored);

      await resolver.updateLineUpRule(admin, {
        name: "PlayerGenderRule",
        notBlockingForClubs: [CLUB_A, CLUB_A],
      });

      expect(stored.update).toHaveBeenCalledWith(
        expect.objectContaining({
          meta: expect.objectContaining({ notBlockingForClubs: [CLUB_A] }),
        }),
        { transaction }
      );
    });

    it("refuses clubs that do not exist with CLUB_NOT_FOUND, before writing", async () => {
      jest.spyOn(Club, "findAll").mockResolvedValue([{ id: CLUB_A }] as Club[]);
      const findOne = jest.spyOn(Rule, "findOne");

      const error = await errorOf(
        resolver.updateLineUpRule(admin, {
          name: "PlayerGenderRule",
          deactivatedForClubs: [CLUB_A, CLUB_B],
        })
      );

      expect(error.extensions["code"]).toBe(ErrorCode.CLUB_NOT_FOUND);
      expect(error.extensions["field"]).toBe("deactivatedForClubs");
      expect(error.extensions["clubIds"]).toEqual([CLUB_B]);
      expect(findOne).not.toHaveBeenCalled();
    });

    it("rolls back and keeps the cache when saving fails", async () => {
      const stored = row("PlayerGenderRule", true);
      jest.spyOn(Rule, "findOne").mockResolvedValue(stored);
      jest.spyOn(Logging, "create").mockRejectedValue(new Error("db down"));

      await expect(
        resolver.updateLineUpRule(admin, { name: "PlayerGenderRule", blocking: true })
      ).rejects.toThrow("db down");

      expect(transaction.rollback).toHaveBeenCalled();
      expect(transaction.commit).not.toHaveBeenCalled();
      expect(assemblyService.clearCache).not.toHaveBeenCalled();
    });
  });
});
