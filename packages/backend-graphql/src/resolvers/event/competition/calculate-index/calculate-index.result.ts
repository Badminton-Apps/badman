import { Field, ID, Int, ObjectType } from "@nestjs/graphql";

@ObjectType()
export class CalculateIndexContributingPlayer {
  @Field(() => ID)
  id!: string;

  @Field(() => String, { nullable: true })
  gender?: string | null;

  @Field(() => Int)
  single!: number;

  @Field(() => Int)
  double!: number;

  @Field(() => Int)
  mix!: number;
}

@ObjectType()
export class CalculateIndexResult {
  @Field(() => ID)
  key!: string;

  @Field(() => Int, {
    nullable: true,
    description:
      "Team index of the base players. Null until the team has four base players, two men and two women for a mixed team (BAD-401).",
  })
  index!: number | null;

  @Field(() => [CalculateIndexContributingPlayer])
  contributingPlayers!: CalculateIndexContributingPlayer[];

  @Field(() => Int)
  missingPlayerCount!: number;
}
