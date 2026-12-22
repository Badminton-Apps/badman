import {
  BelongsToMany,
  Column,
  DataType,
  Default,
  HasMany,
  IsUUID,
  Model,
  PrimaryKey,
  Table,
} from "sequelize-typescript";

import { Field, ID, InputType, ObjectType, OmitType, PartialType } from "@nestjs/graphql";
import {
  BelongsToManyAddAssociationMixin,
  BelongsToManyAddAssociationsMixin,
  BelongsToManyCountAssociationsMixin,
  BelongsToManyGetAssociationsMixin,
  BelongsToManyHasAssociationMixin,
  BelongsToManyHasAssociationsMixin,
  BelongsToManyRemoveAssociationMixin,
  BelongsToManyRemoveAssociationsMixin,
  BelongsToManySetAssociationsMixin,
  BuildOptions,
  HasManyAddAssociationMixin,
  HasManyAddAssociationsMixin,
  HasManyCountAssociationsMixin,
  HasManyGetAssociationsMixin,
  HasManyHasAssociationMixin,
  HasManyHasAssociationsMixin,
  HasManyRemoveAssociationMixin,
  HasManyRemoveAssociationsMixin,
  HasManySetAssociationsMixin,
} from "sequelize";
import { Slugify } from "../../../types";
import { Role } from "../../security";
import { Location } from "../location.model";
import { LocationEventTournamentMembership } from "./location-event-membership.model";
import { SubEventTournament } from "./sub-event-tournament.model";
import { Relation } from "../../../wrapper";

@Table({
  timestamps: true,
  // Soft delete (BAD-475): destroy() sets deletedAt, normal queries skip deleted events.
  paranoid: true,
  schema: "event",
  // Unique among events that are not deleted (BAD-475). Keep in sync with
  // database/migrations/20261223100100-soft_delete_unique_indexes.js. This list replaces
  // @Index decorators on this model, so every index of the model is declared here.
  indexes: [
    {
      name: "event_tournaments_slug_active_key",
      unique: true,
      fields: ["slug"],
      where: { deletedAt: null },
    },
    {
      name: "event_tournaments_natural_active_key",
      unique: true,
      fields: ["name", "firstDay", "visualCode"],
      where: { deletedAt: null },
    },
  ],
})
@ObjectType({ description: "A EventTournament" })
export class EventTournament extends Model {
  constructor(values?: Partial<EventTournament>, options?: BuildOptions) {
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

  // Who soft deleted the record (BAD-475). No foreign key: like the actor of an audit entry,
  // it stays when that player is removed. Not a GraphQL field, so no input type can set it.
  @Column(DataType.UUIDV4)
  declare deletedById?: string | null;

  @Field(() => String, { nullable: true })
  @Column(DataType.STRING)
  tournamentNumber?: string;

  @Field(() => String)
  @Column(DataType.STRING)
  declare name: string;

  @Field(() => Date, { nullable: true })
  @Column(DataType.DATE)
  firstDay?: Date;

  @Field(() => Date, { nullable: true })
  @Column(DataType.DATE)
  lastSync?: Date;

  @Field(() => Date, { nullable: true })
  @Column(DataType.DATE)
  openDate?: Date;

  @Field(() => Date, { nullable: true })
  @Column(DataType.DATE)
  closeDate?: Date;

  @Field(() => String, { nullable: true })
  @Column(DataType.STRING)
  dates?: string;

  @BelongsToMany(() => Location, () => LocationEventTournamentMembership)
  locations?: Relation<Location[]>;

  @HasMany(() => SubEventTournament, {
    foreignKey: "eventId",
    onDelete: "CASCADE",
  })
  subEventTournaments?: Relation<SubEventTournament[]>;

  @Field(() => String, { nullable: true })
  @Column(DataType.STRING)
  visualCode?: string;

  @Field(() => String, { nullable: true })
  @Column(DataType.STRING)
  slug?: string;

  @Field(() => Boolean, { nullable: true })
  @Column(DataType.BOOLEAN)
  official?: boolean;

  @Field(() => String, { nullable: true })
  @Column(DataType.STRING)
  state?: string;

  @Field(() => String, { nullable: true })
  @Column(DataType.STRING)
  country?: string;

  @Field(() => [Role], { nullable: true })
  @HasMany(() => Role, {
    foreignKey: "linkId",
    constraints: false,
    scope: {
      linkType: "tournament",
    },
  })
  roles?: Relation<Role[]>;

  regenerateSlug!: Slugify<EventTournament>;

  // Has many subEvent
  getSubEventTournaments!: HasManyGetAssociationsMixin<SubEventTournament>;
  setSubEventTournaments!: HasManySetAssociationsMixin<SubEventTournament, string>;
  addSubEventTournaments!: HasManyAddAssociationsMixin<SubEventTournament, string>;
  addsubEventTournament!: HasManyAddAssociationMixin<SubEventTournament, string>;
  removesubEventTournament!: HasManyRemoveAssociationMixin<SubEventTournament, string>;
  removeSubEventTournaments!: HasManyRemoveAssociationsMixin<SubEventTournament, string>;
  hassubEventTournament!: HasManyHasAssociationMixin<SubEventTournament, string>;
  hasSubEventTournaments!: HasManyHasAssociationsMixin<SubEventTournament, string>;
  countSubEventTournaments!: HasManyCountAssociationsMixin;

  // Belongs to many Location
  getLocations!: BelongsToManyGetAssociationsMixin<Location>;
  setLocations!: BelongsToManySetAssociationsMixin<Location, string>;
  addLocations!: BelongsToManyAddAssociationsMixin<Location, string>;
  addLocation!: BelongsToManyAddAssociationMixin<Location, string>;
  removeLocation!: BelongsToManyRemoveAssociationMixin<Location, string>;
  removeLocations!: BelongsToManyRemoveAssociationsMixin<Location, string>;
  hasLocation!: BelongsToManyHasAssociationMixin<Location, string>;
  hasLocations!: BelongsToManyHasAssociationsMixin<Location, string>;
  countLocation!: BelongsToManyCountAssociationsMixin;

  // Has many Role
  getRoles!: HasManyGetAssociationsMixin<Role>;
  setRoles!: HasManySetAssociationsMixin<Role, string>;
  addRoles!: HasManyAddAssociationsMixin<Role, string>;
  addRole!: HasManyAddAssociationMixin<Role, string>;
  removeRole!: HasManyRemoveAssociationMixin<Role, string>;
  removeRoles!: HasManyRemoveAssociationsMixin<Role, string>;
  hasRole!: HasManyHasAssociationMixin<Role, string>;
  hasRoles!: HasManyHasAssociationsMixin<Role, string>;
  countRoles!: HasManyCountAssociationsMixin;
}

@InputType()
export class EventTournamentUpdateInput extends PartialType(
  OmitType(EventTournament, ["createdAt", "updatedAt", "roles"] as const),
  InputType
) {}

@InputType()
export class EventTournamentNewInput extends PartialType(
  OmitType(EventTournamentUpdateInput, ["id"] as const),
  InputType
) {}
