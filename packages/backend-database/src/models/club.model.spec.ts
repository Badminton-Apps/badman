import "reflect-metadata";
import { LoggingAction } from "@badman/utils";
import { Transaction } from "sequelize";
import { AuditService } from "../audit/audit.service";
import { Club } from "./club.model";
import { Claim, Role } from "./security";

describe("Club.createBaseRole (BAD-473)", () => {
  const transaction = {} as Transaction;
  const club = { id: "club-1" } as Club;
  let audit: jest.SpyInstance;
  let role: { id: string; setClub: jest.Mock; setClaims: jest.Mock };

  beforeEach(() => {
    role = { id: "role-1", setClub: jest.fn(), setClaims: jest.fn() };
    audit = jest.spyOn(AuditService, "record").mockResolvedValue(undefined);
    jest.spyOn(Claim, "findAll").mockResolvedValue([{ id: "c-1" }, { id: "c-2" }] as Claim[]);
  });

  afterEach(() => jest.restoreAllMocks());

  it("records the admin role it creates, with its claims", async () => {
    jest.spyOn(Role, "findOrCreate").mockResolvedValue([role as unknown as Role, true]);

    await Club.createBaseRole(club, { transaction });

    expect(audit).toHaveBeenCalledWith(
      {
        action: LoggingAction.RoleChanged,
        entity: "Role",
        id: "role-1",
        before: null,
        after: { name: "Admin", linkId: "club-1", claimIds: ["c-1", "c-2"] },
      },
      transaction
    );
  });

  it("records nothing when the club has its admin role already", async () => {
    jest.spyOn(Role, "findOrCreate").mockResolvedValue([role as unknown as Role, false]);

    await Club.createBaseRole(club, { transaction });

    expect(audit).not.toHaveBeenCalled();
  });
});
