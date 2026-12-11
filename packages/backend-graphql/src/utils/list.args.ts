import { PROTECTED_PLAYER_COLUMNS } from "@badman/backend-database";
import { ArgsType, Field, Int, InputType } from "@nestjs/graphql";
import { GraphQLError } from "graphql";
import { GraphQLJSONObject } from "graphql-type-json";
import { FindOptions, WhereOptions } from "sequelize";
import { ErrorCode } from "./error-codes";
import { queryFixer } from "./queryFixer";

/** `email`, `Player.email` and `$Player.email$` all name the column `email`. */
const columnOf = (reference: string) =>
  reference
    .replace(/^\$|\$$/g, "")
    .split(".")
    .pop() ?? reference;

const isProtectedColumn = (reference: unknown): reference is string =>
  typeof reference === "string" && PROTECTED_PLAYER_COLUMNS.includes(columnOf(reference));

const protectedColumnIn = (filter: unknown): string | undefined => {
  if (Array.isArray(filter)) {
    return filter.map(protectedColumnIn).find((column) => column !== undefined);
  }
  if (!filter || typeof filter !== "object") {
    return undefined;
  }
  for (const [key, value] of Object.entries(filter)) {
    if (isProtectedColumn(key)) return columnOf(key);
    if (key === "$col" && isProtectedColumn(value)) return columnOf(value);
    const nested = protectedColumnIn(value);
    if (nested) return nested;
  }
  return undefined;
};

/**
 * A hidden value can still be read through a filter or a sort order (does this
 * e-mail exist, who is older), so lists refuse both on protected columns.
 */
const assertNoProtectedColumns = (args: ListArgs) => {
  const column =
    protectedColumnIn(args.where) ?? args.order?.map(({ field }) => field).find(isProtectedColumn);
  if (column) {
    throw new GraphQLError(`Lists cannot be filtered or sorted on "${columnOf(column)}"`, {
      extensions: { code: ErrorCode.BAD_USER_INPUT, field: columnOf(column) },
    });
  }
};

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
    assertNoProtectedColumns(args);
    return {
      limit: args.take,
      offset: args.skip,
      where: queryFixer(args.where),
      order: args.order?.map(({ field, direction }) => [field, direction]) ?? [],
    } as FindOptions;
  }
}
