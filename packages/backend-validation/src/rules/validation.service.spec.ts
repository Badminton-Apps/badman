import { Rule, Team } from "@badman/backend-database";
import { ValidationRule } from "./_rule.base";
import { defaultRuleMeta, RuleMeta, ruleMeta, ValidationService } from "./validation.service";

type Data = { value: number };
type Err = { message: string; blocking?: boolean };
type Out = { valid?: boolean; errors?: Err[]; warnings?: Err[] };

class FailingRule extends ValidationRule<Data, Out> {
  static override description = "failing";
  async validate(): Promise<Out> {
    return {
      valid: false,
      errors: [{ message: "failing.error" }],
      warnings: [{ message: "failing.warning" }],
    };
  }
}

class OtherRule extends ValidationRule<Data, Out> {
  static override description = "other";
  static override canBlock = false;
  async validate(): Promise<Out> {
    return { valid: false, errors: [{ message: "other.error" }] };
  }
}

class TestValidationService extends ValidationService<Data, Err> {
  override group = "test-group";
  override async onApplicationBootstrap() {
    await this.registerRule(FailingRule);
    await this.registerRule(OtherRule);
  }
  override async fetchData(): Promise<Data> {
    return { value: 1 };
  }
}

const emptyMeta: RuleMeta = {
  activatedForUsers: [],
  activatedForTeams: [],
  activatedForClubs: [],
  deactivatedForUsers: [],
  deactivatedForTeams: [],
  deactivatedForClubs: [],
};

const ruleRow = (name: string, activated: boolean, meta: Partial<RuleMeta> = {}) =>
  ({ group: "test-group", name, activated, meta: { ...emptyMeta, ...meta } }) as unknown as Rule;

describe("ValidationService", () => {
  let service: TestValidationService;

  const configure = (rows: Rule[]) => jest.spyOn(Rule, "findAll").mockResolvedValue(rows);

  beforeEach(async () => {
    jest.spyOn(Rule, "findOrCreate").mockResolvedValue([{} as Rule, true]);
    jest.spyOn(Team, "findByPk").mockResolvedValue({ clubId: "club-a" } as Team);
    service = new TestValidationService();
    await service.onApplicationBootstrap();
  });

  afterEach(() => jest.restoreAllMocks());

  describe("switching a rule off for one club", () => {
    it("skips an active rule for a club it is switched off for", async () => {
      configure([
        ruleRow("FailingRule", true, { deactivatedForClubs: ["club-a"] }),
        ruleRow("OtherRule", true),
      ]);

      const result = await service.validate({}, { clubId: "club-a" });

      expect(result.validators).toEqual(["OtherRule"]);
      expect(result.errors).toEqual([{ message: "other.error" }]);
    });

    it("still runs that rule for other clubs", async () => {
      configure([ruleRow("FailingRule", true, { deactivatedForClubs: ["club-a"] })]);

      const result = await service.validate({}, { clubId: "club-b" });

      expect(result.validators).toEqual(["FailingRule"]);
    });

    it("finds the club of the team", async () => {
      configure([ruleRow("FailingRule", true, { deactivatedForClubs: ["club-a"] })]);

      const result = await service.validate({}, { teamId: "team-1" });

      expect(Team.findByPk).toHaveBeenCalledWith("team-1", { attributes: ["clubId"] });
      expect(result.validators).toEqual([]);
    });

    it("skips an active rule for a team or user it is switched off for", async () => {
      configure([
        ruleRow("FailingRule", true, { deactivatedForTeams: ["team-1"] }),
        ruleRow("OtherRule", true, { deactivatedForUsers: ["user-1"] }),
      ]);

      const result = await service.validate({}, { teamId: "team-1", clubId: "club-a" });
      expect(result.validators).toEqual(["OtherRule"]);

      await service.clearCache();
      const forUser = await service.validate({}, { playerId: "user-1", clubId: "club-a" });
      expect(forUser.validators).toEqual(["FailingRule"]);
    });

    it("keeps an inactive rule switched on for one club, unless also switched off for it", async () => {
      configure([
        ruleRow("FailingRule", false, { activatedForClubs: ["club-a"] }),
        ruleRow("OtherRule", false, {
          activatedForClubs: ["club-a"],
          deactivatedForTeams: ["team-1"],
        }),
      ]);

      const result = await service.validate({}, { teamId: "team-1", clubId: "club-a" });

      expect(result.validators).toEqual(["FailingRule"]);
    });

    it("runs an active rule when nothing says who it runs for", async () => {
      configure([ruleRow("FailingRule", true, { deactivatedForClubs: ["club-a"] })]);

      const result = await service.validate({});

      expect(result.validators).toEqual(["FailingRule"]);
    });

    it("copes with rows stored without meta", async () => {
      configure([{ group: "test-group", name: "FailingRule", activated: true } as Rule]);

      const result = await service.validate({}, { clubId: "club-a" });

      expect(result.validators).toEqual(["FailingRule"]);
    });
  });

  describe("blocking", () => {
    it("marks the errors of a blocking rule, not its warnings", async () => {
      configure([ruleRow("FailingRule", true, { blocking: true }), ruleRow("OtherRule", true)]);

      const result = await service.validate({}, { clubId: "club-a" });

      expect(result.errors).toEqual([
        { message: "failing.error", blocking: true },
        { message: "other.error" },
      ]);
      expect(result.warnings).toEqual([{ message: "failing.warning" }]);
      expect(result.blocked).toBe(true);
    });

    it("does not block by default", async () => {
      configure([ruleRow("FailingRule", true), ruleRow("OtherRule", true)]);

      const result = await service.validate({}, { clubId: "club-a" });

      expect(result.errors?.some((e) => e.blocking)).toBe(false);
      expect(result.blocked).toBe(false);
      expect(result.valid).toBe(false);
    });

    it("only warns for a club the blocking is lifted for", async () => {
      configure([
        ruleRow("FailingRule", true, { blocking: true, notBlockingForClubs: ["club-a"] }),
      ]);

      const forA = await service.validate({}, { clubId: "club-a" });
      const forB = await service.validate({}, { clubId: "club-b" });

      expect(forA.blocked).toBe(false);
      expect(forA.errors).toEqual([{ message: "failing.error" }]);
      expect(forB.blocked).toBe(true);
    });

    it("tells whether any rule blocks for a club without validating", async () => {
      configure([
        ruleRow("FailingRule", true, { blocking: true, notBlockingForClubs: ["club-a"] }),
      ]);

      await expect(service.anyRuleBlocks({ clubId: "club-a" })).resolves.toBe(false);
      await expect(service.anyRuleBlocks({ clubId: "club-b" })).resolves.toBe(true);
    });

    it("does not count a blocking rule that is switched off for the club", async () => {
      configure([
        ruleRow("FailingRule", true, { blocking: true, deactivatedForClubs: ["club-a"] }),
      ]);

      await expect(service.anyRuleBlocks({ clubId: "club-a" })).resolves.toBe(false);
    });
  });

  describe("registeredRules", () => {
    it("lists the rules of the group with their description and whether they may block", () => {
      expect(service.registeredRules()).toEqual([
        { name: "FailingRule", description: "failing", canBlock: true },
        { name: "OtherRule", description: "other", canBlock: false },
      ]);
    });
  });

  it("does not block with a rule that may never block, whatever its setting says", async () => {
    configure([ruleRow("OtherRule", true, { blocking: true })]);

    const result = await service.validate({}, { clubId: "club-a" });

    expect(result.blocked).toBe(false);
    await expect(service.anyRuleBlocks({ clubId: "club-a" })).resolves.toBe(false);
  });

  it("does not cache settings read before the cache was cleared", async () => {
    let finishOldRead: (rows: Rule[]) => void = () => undefined;
    const findAll = jest
      .spyOn(Rule, "findAll")
      .mockImplementationOnce(
        () => new Promise<Rule[]>((resolve) => (finishOldRead = resolve)) as never
      )
      .mockResolvedValue([ruleRow("FailingRule", true, { blocking: true })]);

    const oldRead = service.anyRuleBlocks({ clubId: "club-a" });
    await service.clearCache();
    finishOldRead([ruleRow("FailingRule", true)]);
    await expect(oldRead).resolves.toBe(false);

    await expect(service.anyRuleBlocks({ clubId: "club-a" })).resolves.toBe(true);
    expect(findAll).toHaveBeenCalledTimes(2);
  });

  describe("ruleMeta", () => {
    it("fills in the defaults for a row without settings", () => {
      expect(ruleMeta({ meta: undefined })).toEqual(defaultRuleMeta());
      expect(defaultRuleMeta()).toMatchObject({ blocking: false, notBlockingForClubs: [] });
    });

    it("keeps what the row stores", () => {
      expect(ruleMeta({ meta: { blocking: true, deactivatedForClubs: ["club-a"] } })).toMatchObject(
        {
          blocking: true,
          deactivatedForClubs: ["club-a"],
          activatedForClubs: [],
        }
      );
    });
  });
});
