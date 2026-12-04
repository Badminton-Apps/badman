import { randomUUID } from "crypto";
import { Field, ID, InputType, Int, ObjectType, OmitType, PartialType } from "@nestjs/graphql";
import {
  BelongsToGetAssociationMixin,
  BelongsToSetAssociationMixin,
  BuildOptions,
  DestroyOptions,
  Op,
  SaveOptions,
  Transaction,
  UpdateOptions,
} from "sequelize";
import {
  AfterBulkCreate,
  AfterBulkUpdate,
  AfterCreate,
  AfterDestroy,
  AfterUpdate,
  AfterUpsert,
  BelongsTo,
  Column,
  DataType,
  Default,
  ForeignKey,
  Index,
  IsUUID,
  Model,
  PrimaryKey,
  Table,
  Unique,
} from "sequelize-typescript";
import { GamePlayerMembership } from "../event";
import { Player } from "../player.model";
import { RankingLastPlace } from "./ranking-last-place.model";
import { RankingSystem } from "./ranking-system.model";
import { Relation } from "../../wrapper";

@Table({
  timestamps: true,
  schema: "ranking",
})
@ObjectType({ description: "A RankingPlace" })
export class RankingPlace extends Model {
  constructor(values?: Partial<RankingPlace>, options?: BuildOptions) {
    super(values, options);
  }

  @Default(DataType.UUIDV4)
  @IsUUID(4)
  @PrimaryKey
  @Field(() => ID)
  @Column(DataType.UUIDV4)
  override id!: string;

  @Field(() => Date, { nullable: true })
  override updatedAt?: Date;

  @Field(() => Date, { nullable: true })
  override createdAt?: Date;

  @Unique("unique_constraint")
  @Index({
    name: "ranking_index",
    using: "BTREE",
  })
  @Field(() => Date, { nullable: true })
  @Column(DataType.DATE)
  rankingDate?: Date;

  @Field(() => String, { nullable: true })
  @Column(DataType.STRING)
  gender?: string;

  @Field(() => Int, { nullable: true })
  @Column(DataType.NUMBER)
  singlePoints?: number;
  @Field(() => Int, { nullable: true })
  @Column(DataType.NUMBER)
  mixPoints?: number;
  @Field(() => Int, { nullable: true })
  @Column(DataType.NUMBER)
  doublePoints?: number;

  @Field(() => Int, { nullable: true })
  @Column(DataType.NUMBER)
  singlePointsDowngrade?: number;
  @Field(() => Int, { nullable: true })
  @Column(DataType.NUMBER)
  mixPointsDowngrade?: number;
  @Field(() => Int, { nullable: true })
  @Column(DataType.NUMBER)
  doublePointsDowngrade?: number;

  @Field(() => Int, { nullable: true })
  @Column(DataType.NUMBER)
  singleRank?: number;
  @Field(() => Int, { nullable: true })
  @Column(DataType.NUMBER)
  mixRank?: number;
  @Field(() => Int, { nullable: true })
  @Column(DataType.NUMBER)
  doubleRank?: number;

  @Field(() => Int, { nullable: true })
  @Column(DataType.NUMBER)
  totalSingleRanking?: number;
  @Field(() => Int, { nullable: true })
  @Column(DataType.NUMBER)
  totalMixRanking?: number;
  @Field(() => Int, { nullable: true })
  @Column(DataType.NUMBER)
  totalDoubleRanking?: number;

  @Field(() => Int, { nullable: true })
  @Column(DataType.NUMBER)
  totalWithinSingleLevel?: number;
  @Field(() => Int, { nullable: true })
  @Column(DataType.NUMBER)
  totalWithinMixLevel?: number;
  @Field(() => Int, { nullable: true })
  @Column(DataType.NUMBER)
  totalWithinDoubleLevel?: number;

  @Field(() => Int, { nullable: true })
  @Column(DataType.NUMBER)
  single?: number;
  @Field(() => Int, { nullable: true })
  @Column(DataType.NUMBER)
  mix?: number;
  @Field(() => Int, { nullable: true })
  @Column(DataType.NUMBER)
  double?: number;

  @Default(false)
  @Field(() => Boolean, { nullable: true })
  @Column(DataType.BOOLEAN)
  singleInactive?: boolean;
  @Default(false)
  @Field(() => Boolean, { nullable: true })
  @Column(DataType.BOOLEAN)
  mixInactive?: boolean;
  @Default(false)
  @Field(() => Boolean, { nullable: true })
  @Column(DataType.BOOLEAN)
  doubleInactive?: boolean;

  @Field(() => Boolean, { nullable: true })
  @Column(DataType.BOOLEAN)
  updatePossible?: boolean;

  @Unique("unique_constraint")
  @ForeignKey(() => Player)
  @Index({
    name: "ranking_index",
    using: "BTREE",
  })
  @Field(() => ID, { nullable: true })
  @Column(DataType.UUIDV4)
  playerId?: string;

  @Unique("unique_constraint")
  @ForeignKey(() => RankingSystem)
  @Index({
    name: "ranking_index",
    using: "BTREE",
  })
  @Field(() => ID, { nullable: true })
  @Column(DataType.UUIDV4)
  systemId?: string;

  @Field(() => Player, { nullable: true })
  @BelongsTo(() => Player, "playerId")
  player?: Relation<Player>;

  @BelongsTo(() => RankingSystem, {
    foreignKey: "systemId",
    onDelete: "CASCADE",
  })
  rankingSystem?: Relation<RankingSystem>;

  // Belongs to Player
  getPlayer!: BelongsToGetAssociationMixin<Player>;
  setPlayer!: BelongsToSetAssociationMixin<Player, string>;

  // Belongs to RankingSystem
  getRankingSystem!: BelongsToGetAssociationMixin<RankingSystem>;
  setRankingSystem!: BelongsToSetAssociationMixin<RankingSystem, string>;

  // #region Hooks

  @AfterUpdate
  static async updateLatestRankingsUpdates(
    instances: RankingPlace[] | RankingPlace,
    options: UpdateOptions
  ) {
    if (!Array.isArray(instances)) {
      instances = [instances];
    }

    await this.updateLatestRankings(instances, options, "update");
  }

  // @BeforeCreate
  // @BeforeBulkCreate
  // static async addEmptyValues(instances: RankingPlace[] | RankingPlace, options: SaveOptions) {
  //   if (!Array.isArray(instances)) {
  //     instances = [instances];
  //   }

  //   for (const instance of instances) {
  //     // We are missing values
  //     if (!instance.single || !instance.double || !instance.mix) {
  //       const prevRankingPlace = await RankingPlace.findOne({
  //         where: {
  //           playerId: instance.playerId,
  //           systemId: instance.systemId,
  //           rankingDate: {
  //             [Op.lt]: instance.rankingDate,
  //           },
  //         },
  //         limit: 1,
  //         order: [['rankingDate', 'DESC']],
  //         transaction: options?.transaction,
  //       });

  //       if (prevRankingPlace) {
  //         if ((instance.single ?? 0) === 0) {
  //           instance.single = prevRankingPlace.single;
  //         }
  //         if ((instance.double ?? 0) === 0) {
  //           instance.double = prevRankingPlace.double;
  //         }
  //         if ((instance.mix ?? 0) === 0) {
  //           instance.mix = prevRankingPlace.mix;
  //         }
  //       }
  //     }
  //   }
  // }

  @AfterUpdate
  @AfterUpsert
  @AfterBulkUpdate
  static async updateGames(instances: RankingPlace[] | RankingPlace, options: UpdateOptions) {
    if (!Array.isArray(instances)) {
      instances = [instances];
    }

    await this.updateGameRanking(
      instances.filter((r) => r && r?.playerId && r?.systemId && r?.rankingDate),
      options
    );
  }

  @AfterCreate
  @AfterUpsert
  @AfterBulkCreate
  static async updateLatestRankingsCreate(
    instances: RankingPlace[] | RankingPlace,
    options: SaveOptions
  ) {
    if (!Array.isArray(instances)) {
      instances = [instances];
    }

    const instancesToCheck = instances.filter(
      (r) => r && r?.playerId && r?.systemId && r?.rankingDate
    );

    await this.updateLatestRankings(instancesToCheck, options, "create");
  }

  @AfterDestroy
  static async updateLatestRankingsDestroy(
    instances: RankingPlace[] | RankingPlace,
    options: DestroyOptions
  ) {
    if (!Array.isArray(instances)) {
      instances = [instances];
    }

    const currentInstances: RankingPlace[] = [];

    for (const instance of instances) {
      const lastRanking = await RankingPlace.findOne({
        where: {
          playerId: instance.playerId,
          systemId: instance.systemId,
        },
        transaction: options?.transaction,
        limit: 1,
        order: [["rankingDate", "DESC"]],
      });
      if (lastRanking) {
        currentInstances.push(lastRanking);
      }
    }

    await this.updateLatestRankings(currentInstances, options, "destroy");
  }

  static async updateLatestRankings(
    instances: RankingPlace[],
    options: SaveOptions | UpdateOptions,
    type: "create" | "update" | "destroy"
  ) {
    const rankingLastPlaces = instances.map((r) => r.asLastRankingPlace());
    if (rankingLastPlaces.length === 0) {
      return;
    }
    const whereOr = rankingLastPlaces?.map((r) => {
      if (!r) {
        throw new Error(`RankingLastPlace is undefined`);
      } else if (!r.playerId) {
        throw new Error(`RankingLastPlace.playerId is undefined`);
      } else if (!r.systemId) {
        throw new Error(`RankingLastPlace.systemId is undefined`);
      } else if (!r.rankingDate) {
        throw new Error(`RankingLastPlace.rankingDate is undefined`);
      }

      const filter: {
        playerId?: string;
        systemId?: string;
      } = {
        playerId: r.playerId,
        systemId: r.systemId,
      };

      return filter;
    });

    // Find where the last ranking place is not the same as the current one
    const current = await RankingLastPlace.findAll({
      where: {
        [Op.or]: whereOr,
      },
      transaction: options.transaction,
    });

    // One write for the whole batch instead of a findOrCreate and an update
    // per player (BAD-417, E1). Places are applied in order, so a later place
    // of the same player sees what an earlier one wrote, as before.
    const key = (playerId?: string, systemId?: string) =>
      `${playerId?.toLowerCase()}:${systemId?.toLowerCase()}`;
    const stored = new Map(
      current.map((c) => [
        key(c.playerId, c.systemId),
        c.get({ plain: true }) as Partial<RankingLastPlace>,
      ])
    );
    // The last place as the batch leaves it, to apply the places in order and
    // skip unchanged rows; and what to send: the whole place for a new last
    // place, only the values the places set for an existing one.
    const state = new Map<string, Partial<RankingLastPlace>>();
    const writes = new Map<string, { values: Partial<RankingLastPlace>; isNew: boolean }>();

    for (const instance of rankingLastPlaces) {
      const k = key(instance.playerId, instance.systemId);
      const existing = state.get(k) ?? stored.get(k);
      if (!existing) {
        // Only a created place starts a last place; update and destroy only
        // change existing ones.
        if (type === "create") {
          state.set(k, instance);
          writes.set(k, { values: instance, isNew: true });
        }
        continue;
      }
      if (
        existing.rankingDate &&
        instance.rankingDate &&
        new Date(instance.rankingDate) < new Date(existing.rankingDate)
      ) {
        continue;
      }
      // Like the update before: empty values in the place keep the stored ones.
      const values = Object.fromEntries(
        Object.entries(instance).filter(([, value]) => value !== undefined && value !== null)
      ) as Partial<RankingLastPlace>;
      const merged = { ...existing, ...values };
      const queued = writes.get(k);
      if (queued || LAST_PLACE_FIELDS.some((f) => !sameValue(existing[f], merged[f]))) {
        state.set(k, merged);
        writes.set(k, {
          values: { ...queued?.values, ...values },
          isNew: queued?.isNew ?? false,
        });
      }
    }

    await upsertLastPlaces([...writes.values()], options.transaction ?? undefined);
  }

  static async updateGameRanking(instances: RankingPlace[], options: UpdateOptions) {
    try {
      for (const instance of instances) {
        // find next ranking place
        const nextRankingPlace = await RankingPlace.findOne({
          where: {
            playerId: instance.playerId,
            systemId: instance.systemId,
            rankingDate: {
              [Op.gt]: instance.rankingDate,
            },
          },
          limit: 1,
          order: [["rankingDate", "ASC"]],
          transaction: options?.transaction,
        });

        const endDate = nextRankingPlace?.rankingDate;
        const dates: { [key: string]: unknown }[] = [
          {
            playedAt: {
              [Op.gte]: instance.rankingDate,
            },
          },
        ];

        if (endDate) {
          dates.push({
            playedAt: {
              [Op.lt]: endDate,
            },
          });
        }

        const p = await instance.getPlayer();
        const games = await p.getGames({
          where: {
            [Op.and]: dates,
          },

          transaction: options?.transaction,
        });

        const gamePlayerMemberships =
          games?.map((g) => {
            return {
              gameId: g.id,
              playerId: p.id,
              systemId: instance.systemId,
              single: instance.single,
              double: instance.double,
              mix: instance.mix,
            };
          }) || [];

        for (const membership of gamePlayerMemberships) {
          const [playerMembership, created] = await GamePlayerMembership.findOrCreate({
            where: {
              playerId: membership.playerId,
              gameId: membership.gameId,
            },
            defaults: membership,
            transaction: options?.transaction,
          });

          if (!created) {
            await playerMembership.update(membership, { transaction: options?.transaction });
          }
        }
      }
    } catch (e) {
      console.error(e);
    }
  }

  asLastRankingPlace() {
    return {
      rankingDate: this.rankingDate,
      singlePoints: this.singlePoints,
      mixPoints: this.mixPoints,
      gender: this.gender,
      doublePoints: this.doublePoints,
      singlePointsDowngrade: this.singlePointsDowngrade,
      mixPointsDowngrade: this.mixPointsDowngrade,
      doublePointsDowngrade: this.doublePointsDowngrade,
      singleRank: this.singleRank,
      mixRank: this.mixRank,
      doubleRank: this.doubleRank,
      totalSingleRanking: this.totalSingleRanking,
      totalMixRanking: this.totalMixRanking,
      totalDoubleRanking: this.totalDoubleRanking,
      totalWithinSingleLevel: this.totalWithinSingleLevel,
      totalWithinMixLevel: this.totalWithinMixLevel,
      totalWithinDoubleLevel: this.totalWithinDoubleLevel,
      single: this.single,
      mix: this.mix,
      double: this.double,
      singleInactive: this.singleInactive,
      mixInactive: this.mixInactive,
      doubleInactive: this.doubleInactive,
      playerId: this.playerId,
      systemId: this.systemId,
    } as Partial<RankingLastPlace>;
  }
}

@InputType()
export class RankingPlaceUpdateInput extends PartialType(
  OmitType(RankingPlace, ["createdAt", "updatedAt", "player", "rankingSystem"] as const),
  InputType
) {}

@InputType()
export class RankingPlaceNewInput extends PartialType(
  OmitType(RankingPlaceUpdateInput, ["id"] as const),
  InputType
) {}

/** The last-place columns a ranking place can change (all but the keys and timestamps). */
const LAST_PLACE_FIELDS = [
  "rankingDate",
  "gender",
  "singlePoints",
  "mixPoints",
  "doublePoints",
  "singlePointsDowngrade",
  "mixPointsDowngrade",
  "doublePointsDowngrade",
  "singleRank",
  "mixRank",
  "doubleRank",
  "totalSingleRanking",
  "totalMixRanking",
  "totalDoubleRanking",
  "totalWithinSingleLevel",
  "totalWithinMixLevel",
  "totalWithinDoubleLevel",
  "single",
  "mix",
  "double",
  "singleInactive",
  "mixInactive",
  "doubleInactive",
] as const satisfies readonly (keyof RankingLastPlace)[];

/**
 * Writes last places with one INSERT ... ON CONFLICT (BAD-417, E1). The
 * conflict branch applies the same rules as the update before, in the
 * database, so a row another writer added or changed since it was read is
 * treated the same way: a place older than the stored one changes nothing,
 * and an empty value keeps the stored one. Raw SQL because bulkCreate's
 * updateOnDuplicate can neither keep stored values nor take a condition.
 */
async function upsertLastPlaces(
  rows: { values: Partial<RankingLastPlace>; isNew: boolean }[],
  transaction?: Transaction
): Promise<void> {
  const sequelize = RankingLastPlace.sequelize;
  if (rows.length === 0 || !sequelize) {
    return;
  }
  const generator = sequelize.getQueryInterface().queryGenerator as {
    quoteTable(table: unknown): string;
    quoteIdentifier(identifier: string): string;
  };
  const table = generator.quoteTable(RankingLastPlace.getTableName());
  const column = (attribute: string) =>
    generator.quoteIdentifier(
      RankingLastPlace.getAttributes()[attribute as keyof RankingLastPlace]?.field ?? attribute
    );
  const columns = ["id", "playerId", "systemId", ...LAST_PLACE_FIELDS, "createdAt", "updatedAt"];
  const now = new Date();

  const values = rows.map(({ values: row, isNew }) => {
    // A new last place gets the model defaults (id, inactive flags), as with
    // create; for an existing one an empty value must stay empty, so that the
    // stored value is kept.
    const full = isNew
      ? (RankingLastPlace.build({ ...row }).get({ plain: true }) as Record<string, unknown>)
      : { ...row, id: randomUUID() };
    const record: Record<string, unknown> = { ...full, createdAt: now, updatedAt: now };
    return `(${columns.map((c) => sequelize.escape((record[c] ?? null) as string)).join(", ")})`;
  });

  const rankingDate = column("rankingDate");
  const sql =
    `INSERT INTO ${table} (${columns.map(column).join(", ")}) VALUES ${values.join(", ")} ` +
    `ON CONFLICT (${column("playerId")}, ${column("systemId")}) DO UPDATE SET ` +
    [
      ...LAST_PLACE_FIELDS.map(
        (f) => `${column(f)} = COALESCE(EXCLUDED.${column(f)}, ${table}.${column(f)})`
      ),
      `${column("updatedAt")} = EXCLUDED.${column("updatedAt")}`,
    ].join(", ") +
    ` WHERE ${table}.${rankingDate} IS NULL OR EXCLUDED.${rankingDate} IS NULL` +
    ` OR EXCLUDED.${rankingDate} >= ${table}.${rankingDate}`;

  await sequelize.query(sql, { transaction });
}

/** Whether a stored value equals a new one; numbers may come back as strings. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a == null || b == null) {
    return a == null && b == null;
  }
  if (a instanceof Date || b instanceof Date) {
    return new Date(a as Date).getTime() === new Date(b as Date).getTime();
  }
  if (typeof a === "number" || typeof b === "number") {
    return Number(a) === Number(b);
  }
  return a === b;
}
