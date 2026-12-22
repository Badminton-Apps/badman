import { Logger } from "@nestjs/common";
import { SubEventTypeEnum } from "./enums";

const logger = new Logger("getLetterForRegion");

export const getLetterForRegion = (type?: SubEventTypeEnum, region?: "vl" | "wl") => {
  if (!type) {
    logger.warn("type is undefined");
    return "";
  }

  if (!region) {
    logger.warn("region is undefined");
    return "";
  }

  switch (type) {
    case SubEventTypeEnum.F:
      return "D";
    case SubEventTypeEnum.M:
      return region === "vl" ? "H" : "M";
    case SubEventTypeEnum.MX:
      return region === "vl" ? "G" : "Mx";
    case SubEventTypeEnum.NATIONAL:
      return "";
  }
};
