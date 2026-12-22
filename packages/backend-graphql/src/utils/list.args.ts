import { PROTECTED_PLAYER_COLUMNS } from "@badman/backend-database";
import { ArgsType, Field, Int, InputType } from "@nestjs/graphql";
import { GraphQLError } from "graphql";
import { GraphQLJSONObject } from "graphql-type-json";
import { FindOptions, WhereOptions } from "sequelize";
import { ErrorCode } from "./error-codes";
import { queryFixer } from "./queryFixer";

/**
 * Columns whose value is hidden from most callers, per model. A hidden value can
 * still be read through a filter or a sort order (does this e-mail exist, who is
 * older), so lists refuse both on these columns.
 */
const PROTECTED_COLUMNS: Record<string, readonly string[]> = {
  Player: PROTECTED_PLAYER_COLUMNS,
  Team: ["email", "phone"],
};

const EVERY_PROTECTED_COLUMN = [...new Set(Object.values(PROTECTED_COLUMNS).flat())];

/** The model a list reads from, by its class name. */
export type ListModel = { name: string };

/**
 * `email` belongs to the list's own model, `Player.email` and `$Player.email$` to
 * the model they name. A list or a prefix that names no known model is checked
 * against every protected column.
 */
const protectedColumn = (reference: unknown, model?: ListModel): string | undefined => {
  if (typeof reference !== "string") return undefined;
  const path = reference.replace(/^\$|\$$/g, "").split(".");
  const column = path.pop() ?? reference;
  const owner = path.pop() ?? model?.name;
  const ownColumns = owner && owner === model?.name ? [] : EVERY_PROTECTED_COLUMN;
  const columns = (owner && PROTECTED_COLUMNS[owner]) || ownColumns;
  return columns.includes(column) ? column : undefined;
};

const protectedColumnIn = (filter: unknown, model?: ListModel): string | undefined => {
  if (Array.isArray(filter)) {
    return filter
      .map((item) => protectedColumnIn(item, model))
      .find((column) => column !== undefined);
  }
  if (!filter || typeof filter !== "object") {
    return undefined;
  }
  for (const [key, value] of Object.entries(filter)) {
    const column =
      protectedColumn(key, model) ??
      (key === "$col" ? protectedColumn(value, model) : undefined) ??
      protectedColumnIn(value, model);
    if (column) return column;
  }
  return undefined;
};

const assertNoProtectedColumns = (args: ListArgs, model?: ListModel) => {
  const column =
    protectedColumnIn(args.where, model) ??
    args.order?.map(({ field }) => protectedColumn(field, model)).find((found) => found);
  if (column) {
    throw new GraphQLError(`Lists cannot be filtered or sorted on "${column}"`, {
      extensions: { code: ErrorCode.BAD_USER_INPUT, field: column },
    });
  }
};

/** The largest page a list returns, unless LIST_MAX_TAKE sets another. */
export const DEFAULT_LIST_MAX_TAKE = 500;

/** Read per call, so a changed setting needs no restart of the list code. */
export const listMaxTake = (): number => {
  const raw = process.env["LIST_MAX_TAKE"]?.trim();
  const configured = raw ? Number(raw) : Number.NaN;
  return Number.isInteger(configured) && configured > 0 ? configured : DEFAULT_LIST_MAX_TAKE;
};

/**
 * A list returns at most one page of `listMaxTake()` rows. A list without a page size is
 * left to its resolver: some return every row of one parent (a club's members, an event's
 * encounters), and the players search sets its own default.
 */
const assertPageSize = (args: ListArgs) => {
  const refuse = (field: "take" | "skip", message: string, extra: Record<string, unknown> = {}) => {
    throw new GraphQLError(message, {
      extensions: { code: ErrorCode.BAD_USER_INPUT, field, ...extra },
    });
  };
  if (args.skip != null && args.skip < 0) refuse("skip", "skip cannot be negative");
  if (args.take == null) return;
  if (args.take < 0) refuse("take", "take cannot be negative");
  const max = listMaxTake();
  if (args.take > max) refuse("take", `A list returns at most ${max} rows per page`, { max });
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

  /**
   * Pass the model the list reads from, so only that model's protected columns are
   * refused. Without it every protected column is refused, whichever model owns it.
   */
  static toFindOptions(args: ListArgs, model?: ListModel) {
    assertNoProtectedColumns(args, model);
    assertPageSize(args);
    return {
      limit: args.take,
      offset: args.skip,
      where: queryFixer(args.where),
      order: args.order?.map(({ field, direction }) => [field, direction]) ?? [],
    } as FindOptions;
  }
}
