import { Field, ID, Int, ObjectType } from "@nestjs/graphql";

/**
 * One time slot the club entered for a hall, on one date (BAD-464). The same
 * counting as the full-hall check: an encounter needs 2 courts, so the slot
 * holds floor(courts / 2) encounters, and every encounter at that hall at
 * exactly that date and time counts.
 */
@ObjectType()
export class HallCapacitySlot {
  @Field(() => Date, { description: "Start of the slot" })
  date!: Date;

  @Field(() => String, { description: "Start time in Brussels, HH:mm" })
  startTime!: string;

  @Field(() => String, { nullable: true, description: "End time in Brussels, HH:mm" })
  endTime?: string;

  @Field(() => Int, { nullable: true })
  courts?: number;

  @Field(() => Int, {
    nullable: true,
    description:
      "Encounters the slot holds. Null when the slot has no number of courts or the hall check is switched off: then no limit is checked.",
  })
  capacity!: number | null;

  @Field(() => Int, { description: "Encounters planned in the slot" })
  planned!: number;

  @Field(() => Int, {
    nullable: true,
    description: "How many more encounters fit, never below 0. Null when capacity is null.",
  })
  free!: number | null;
}

@ObjectType()
export class HallCapacity {
  @Field(() => ID)
  locationId!: string;

  @Field(() => String, { nullable: true })
  locationName?: string;

  @Field(() => [HallCapacitySlot])
  slots!: HallCapacitySlot[];
}
