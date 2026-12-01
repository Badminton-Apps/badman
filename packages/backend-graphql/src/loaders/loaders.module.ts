import { Module } from "@nestjs/common";
import { EncounterListLoaderService } from "./encounter-list-loader.service";
import { PlayerLoaderService } from "./player-loader.service";

/**
 * One home for the request-scoped loaders that several resolver modules share
 * (BAD-415). Nest creates a request-scoped provider once per module that
 * provides it, so modules import this module instead of listing the loaders in
 * their own providers: then a request has one loader, and one cache, per kind.
 */
@Module({
  providers: [EncounterListLoaderService, PlayerLoaderService],
  exports: [EncounterListLoaderService, PlayerLoaderService],
})
export class LoadersModule {}
