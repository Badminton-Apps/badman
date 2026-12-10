import {
  ClubPlayerMembershipNewInput,
  ClubPlayerMembershipUpdateInput,
  CommentNewInput,
  CommentUpdateInput,
  LocationNewInput,
  LocationUpdateInput,
  NotificationUpdateInput,
  RoleNewInput,
  RoleUpdateInput,
  TeamNewInput,
  TeamUpdateInput,
} from "@badman/backend-database";
import { Test } from "@nestjs/testing";
import {
  Args,
  GraphQLSchemaBuilderModule,
  GraphQLSchemaFactory,
  Mutation,
  Query,
  Resolver,
} from "@nestjs/graphql";
import { GraphQLInputObjectType, GraphQLSchema } from "graphql";

/** Only exists to put the inputs in a schema. */
@Resolver()
class InputProbe {
  @Query(() => Boolean)
  probe() {
    return true;
  }

  @Mutation(() => Boolean)
  inputs(
    @Args("a") _a: ClubPlayerMembershipUpdateInput,
    @Args("b") _b: ClubPlayerMembershipNewInput,
    @Args("c") _c: CommentUpdateInput,
    @Args("d") _d: CommentNewInput,
    @Args("e") _e: LocationUpdateInput,
    @Args("f") _f: LocationNewInput,
    @Args("g") _g: NotificationUpdateInput,
    @Args("h") _h: RoleUpdateInput,
    @Args("i") _i: RoleNewInput,
    @Args("j") _j: TeamUpdateInput,
    @Args("k") _k: TeamNewInput
  ) {
    return true;
  }
}

/**
 * Update inputs list the fields an update may change (BAD-469). The fields
 * that tie a record to a club, player or other scope are either absent, or
 * checked in the resolver when they change (`clubId`, `confirmed`, `captainId`,
 * preferred locations, `locked`).
 */
describe("update inputs (BAD-469)", () => {
  let schema: GraphQLSchema;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [GraphQLSchemaBuilderModule],
    }).compile();
    await module.init();
    schema = await module.get(GraphQLSchemaFactory).create([InputProbe]);
  });

  const fieldsOf = (name: string) =>
    Object.keys((schema.getType(name) as GraphQLInputObjectType).getFields()).sort();

  it("membership updates cannot change the player", () => {
    expect(fieldsOf("ClubPlayerMembershipUpdateInput")).toEqual(
      ["clubId", "confirmed", "end", "id", "membershipType", "start"].sort()
    );
  });

  it("membership updates do not fill in a start date", () => {
    const start = (
      schema.getType("ClubPlayerMembershipUpdateInput") as GraphQLInputObjectType
    ).getFields()["start"];
    expect(start.defaultValue).toBeUndefined();
  });

  it("role updates may leave the claims out", () => {
    const claims = (schema.getType("RoleUpdateInput") as GraphQLInputObjectType).getFields()[
      "claims"
    ];
    expect(String(claims.type)).toBe("[ClaimUpdateInput!]");
  });

  it("comment updates only change the text", () => {
    expect(fieldsOf("CommentUpdateInput")).toEqual(["id", "message"]);
  });

  it("location updates cannot change the club", () => {
    expect(fieldsOf("LocationUpdateInput")).not.toContain("clubId");
  });

  it("notification updates only change the read state", () => {
    expect(fieldsOf("NotificationUpdateInput")).toEqual(["id", "read"]);
  });

  it("role updates cannot change what the role is linked to", () => {
    expect(fieldsOf("RoleUpdateInput")).toEqual(
      ["claims", "description", "id", "locked", "name"].sort()
    );
  });

  it("team updates cannot change the cross-season link", () => {
    expect(fieldsOf("TeamUpdateInput")).not.toContain("link");
    expect(fieldsOf("TeamUpdateInput")).not.toContain("teamNumber");
  });

  it("create inputs keep the fields a new record needs", () => {
    expect(fieldsOf("ClubPlayerMembershipNewInput")).toEqual(
      expect.arrayContaining(["clubId", "playerId", "start", "confirmed"])
    );
    expect(fieldsOf("CommentNewInput")).toEqual(
      expect.arrayContaining(["clubId", "linkId", "linkType", "message"])
    );
    expect(fieldsOf("LocationNewInput")).toEqual(
      expect.arrayContaining(["clubId", "name", "coordinates"])
    );
    expect(fieldsOf("RoleNewInput")).toEqual(
      expect.arrayContaining(["claims", "linkId", "linkType", "name"])
    );
    expect(fieldsOf("TeamNewInput")).toEqual(
      expect.arrayContaining(["clubId", "link", "teamNumber", "entry", "players"])
    );
  });
});
