import * as Sentry from "@sentry/nestjs";
import { sentryOptions } from "./sentry-options";

if (process.env["SENTRY_DSN"]) {
  Sentry.init(sentryOptions(process.env));
}
