import { ArgsType, Field, Int, InputType } from "@nestjs/graphql";
import { GraphQLJSONObject } from "graphql-type-json";
import { FindOptions, WhereOptions } from "sequelize";
import { queryFixer } from "./queryFixer";

@InputType()
export class SortOrderType {
  @Field(() => String)
  field!: string;

  @Field(() => String)
  direction!: string;
}

export class SortOrder {
  field!: string;
  direction!: string;
}

@ArgsType()
export class WhereArgs {
  @Field(() => GraphQLJSONObject, { nullable: true })
  where?: WhereOptions;
}

@ArgsType()
export class ListArgs extends WhereArgs {
  @Field(() => Int, { nullable: true })
  skip = 0;

  @Field(() => Int, { nullable: true })
  take?: number | null;

  @Field(() => [SortOrderType], { nullable: true })
  order?: SortOrderType[];

  /** True when the client sent no filter, order or paging, so a batched default lookup fits. */
  static isEmpty(args?: ListArgs | null): boolean {
    return !args?.where && !args?.order?.length && args?.take == null && !args?.skip;
  }

  static toFindOptions(args: ListArgs) {
    return {
      limit: args.take,
      offset: args.skip,
      where: queryFixer(args.where),
      order: args.order?.map(({ field, direction }) => [field, direction]) ?? [],
    } as FindOptions;
  }
}
