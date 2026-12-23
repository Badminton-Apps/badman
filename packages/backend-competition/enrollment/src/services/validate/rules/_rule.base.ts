import { EnrollmentValidationData, RuleResult } from "../../../models";
import { Logger } from "@nestjs/common";

/**
 * What a failing rule does when a club submits its enrollment (BAD-398):
 * "block" refuses the submit, "warn" lets it through and reports the failure
 * as a warning. Badminton Vlaanderen decides this per rule; see
 * docs/enrollment-rules.md.
 */
export type SubmitBehaviour = "block" | "warn";

export abstract class Rule {
  protected readonly logger = new Logger(Rule.name);

  abstract readonly onSubmit: SubmitBehaviour;

  abstract validate(enrollment: EnrollmentValidationData): Promise<RuleResult[]>;
}
