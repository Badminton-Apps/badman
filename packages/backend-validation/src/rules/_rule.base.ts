export abstract class ValidationRule<T, O> {
  // a description of the rule
  // abstract description: string;

  static description: string;

  /**
   * Whether Badminton Vlaanderen may make this rule block saving (BAD-452). A rule whose failures
   * must only ever be reported, such as an incomplete line-up (S4-V7), sets this to false.
   */
  static canBlock = true;

  abstract validate(assembly: T): Promise<O>;
}
