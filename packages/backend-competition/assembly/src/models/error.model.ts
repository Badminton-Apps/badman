import { I18nTranslations } from "@badman/utils";
import { PathImpl2 } from "@nestjs/config";
import { Field, ObjectType } from "@nestjs/graphql";
import { GraphQLJSONObject } from "graphql-type-json";

@ObjectType()
export class AssemblyValidationError<T> {
  @Field(() => String, { nullable: true })
  message!: PathImpl2<I18nTranslations>;

  @Field(() => GraphQLJSONObject, { nullable: true })
  params?: T;

  @Field(() => String, { nullable: true })
  id?: string;

  /**
   * True when the rule that reported this error blocks saving the line-up for this club
   * (BAD-452). Absent for errors that are only reported.
   */
  @Field(() => Boolean, { nullable: true })
  blocking?: boolean;
}
