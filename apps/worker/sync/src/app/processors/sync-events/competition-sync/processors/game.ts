import { EncounterGamesGenerationService } from "@badman/backend-encounter-games";
import {
  EncounterCompetition,
  findLatestRankingPlaces,
  Game,
  GamePlayerMembership,
  LatestRankingPlace,
  Player,
  RankingSystem,
} from "@badman/backend-database";
import {
  VisualService,
  XmlMatch,
  XmlMatchTypeID,
  XmlPlayer,
  XmlScoreStatus,
  XmlTournament,
} from "@badman/backend-visual";
import {
  GameLinkType,
  GameStatus,
  GameType,
  getRankingProtected,
  runParallel,
  toCalendarDate,
} from "@badman/utils";
import { Logger, NotFoundException } from "@nestjs/common";
import { isAfter, isBefore, subWeeks } from "date-fns";
import { Op } from "sequelize";
import { StepOptions, StepProcessor } from "../../../../processing";
import { correctWrongPlayers } from "../../../../utils";
import { EncounterStepData } from "./encounter";
import { reverseMapWinnerValue } from "../../../../utils/mapWinnerValues";

/** A game whose players are rewritten, with the players Visual lists for it. */
interface GamePlayersToWrite {
  game: Game;
  slots: { team: number; player: number; dbPlayer: Player }[];
}

export class CompetitionSyncGameProcessor extends StepProcessor {
  public players?: Map<string, Player>;
  public encounters?: EncounterStepData[];

  private _games: Game[] = [];
  private _system?: RankingSystem | null;

  constructor(
    protected readonly visualTournament: XmlTournament,
    protected readonly visualService: VisualService,
    protected readonly encounterGamesGenerationService: EncounterGamesGenerationService,
    options?: StepOptions
  ) {
    if (!options) {
      options = {};
    }
    options.logger = options.logger || new Logger(CompetitionSyncGameProcessor.name);
    super(options);
  }

  public async process(): Promise<Game[]> {
    this._system = await RankingSystem.findOne({
      where: {
        primary: true,
      },
      transaction: this.transaction,
    });

    if (!this._system) {
      throw new NotFoundException(`${RankingSystem.name} primary not found`);
    }

    const games = await Game.findAll({
      where: {
        linkId: {
          [Op.in]: this.encounters?.map((encounter) => encounter?.encounter.id).flat(),
        },
      },
      transaction: this.transaction,
    });

    const promisses = this.encounters?.map((e) => {
      const filtered = games.filter((g) => g.linkId === e.encounter.id);
      return () => this._processEncounter(e.encounter, e.internalId, filtered);
    });

    if (!promisses) {
      return [];
    }

    await runParallel(promisses);

    return this._games;
  }

  private async _processEncounter(
    encounter: EncounterCompetition,
    internalId: number,
    games: Game[]
  ) {
    // Ensure all 8 local game slots exist. Runs BEFORE the sync guards so
    // the invariant holds even when we skip the toernooi merge (e.g. encounter
    // is in the future or finished). Idempotent — skips orders already present;
    // for a finished encounter existing games are never rewritten.
    // Requires a home team to resolve assembly positions; skip with a warning
    // otherwise rather than crashing the whole event sync.
    if (encounter.homeTeamId) {
      try {
        // Returns all games of the encounter, so no need to read them again.
        games = await this.encounterGamesGenerationService.generateGames(
          encounter.id,
          this.transaction
        );
      } catch (err) {
        this.logger.warn(
          `generateGames failed for encounter ${encounter.id} (${(err as Error)?.message}) — continuing without slot generation`
        );
      }
    } else {
      this.logger.warn(`Skipping generateGames for encounter ${encounter.id} — no homeTeamId set`);
    }

    // only get info for games that have been played
    const isAFutureEncounter = isAfter(new Date(encounter.date), new Date());
    if (isAFutureEncounter || !encounter.date) {
      return;
    }

    // Protection: Skip sync if encounter is already finished
    if (encounter.finished) {
      this.logger.debug(
        `Skipping game sync for encounter ${encounter.id} - encounter is marked as finished`
      );
      return;
    }

    const isLastWeek = isBefore(subWeeks(new Date(), 1), new Date(encounter.date));
    const result = await this.visualService.getTeamMatch(
      this.visualTournament.Code,
      internalId,
      !isLastWeek
    );

    const visualMatch = result.filter((m) => m != null || m != undefined) as XmlMatch[];
    const toWrite: GamePlayersToWrite[] = [];
    let gamesSaved = false;

    // Merge toernooi data into local games. Toernooi is the source of truth
    // and will overwrite fields where it has data; the per-field guards below
    // (e.g. `if (xmlGame.Winner != null || game.winner == null)`) ensure that
    // locally-entered data is NOT overwritten when toernooi's field is empty.
    for (const xmlMatch of visualMatch) {
      // Try to find existing game with multiple fallback strategies to prevent duplicates
      let game = games.find(
        (r) => r.order === xmlMatch.MatchOrder && r.visualCode === `${xmlMatch.Code}`
      );

      // Fallback 1: Try to find by visualCode only if not found by both criteria
      if (!game) {
        game = games.find((r) => r.visualCode === `${xmlMatch.Code}`);
      }

      // Fallback 2: Try to find by order only if visualCode doesn't match
      if (!game && xmlMatch.MatchOrder != null) {
        game = games.find((r) => r.order === xmlMatch.MatchOrder && !r.visualCode);
      }

      if (!xmlMatch.Sets) {
        xmlMatch.Sets = { Set: [] };
      }

      // check if the xmlMatch?.Sets?.Set is an array
      if (!Array.isArray(xmlMatch?.Sets?.Set)) {
        xmlMatch.Sets.Set = [xmlMatch?.Sets?.Set];
      }

      let gameStatus: GameStatus;

      switch (xmlMatch.ScoreStatus) {
        case XmlScoreStatus.Retirement:
          gameStatus = GameStatus.RETIREMENT;
          break;
        case XmlScoreStatus.Disqualified:
          gameStatus = GameStatus.DISQUALIFIED;
          break;
        case XmlScoreStatus["No Match"]:
          gameStatus = GameStatus.NO_MATCH;
          break;
        case XmlScoreStatus.Walkover:
          gameStatus = GameStatus.WALKOVER;
          break;
        case XmlScoreStatus.Normal:
        default:
          gameStatus = GameStatus.NORMAL;
          break;
      }

      // Capture original winner state before any updates
      const originalWinner = game?.winner;

      if (!game) {
        // Guard: never exceed 8 game slots per encounter. If all fallbacks missed
        // and we already have 8 games, the Visual API is returning unexpected data
        // (e.g. a 9th match due to a walkover or data issue). Log and skip rather
        // than creating a duplicate slot.
        if (games.length >= 8) {
          this.logger.warn(
            `Encounter ${encounter.id} already has ${games.length} games — skipping Visual match ${xmlMatch.Code} (order ${xmlMatch.MatchOrder}) to prevent duplicate slot`
          );
          continue;
        }

        game = new Game({
          visualCode: xmlMatch.Code,
          winner: reverseMapWinnerValue(xmlMatch.Winner),
          gameType: this._getGameType(xmlMatch.MatchTypeID),
          order: xmlMatch.MatchOrder,
          linkId: encounter.id,
          linkType: GameLinkType.COMPETITION,
          status: gameStatus,
          playedAt: encounter.date,
          set1Team1: xmlMatch?.Sets?.Set?.[0]?.Team1,
          set1Team2: xmlMatch?.Sets?.Set?.[0]?.Team2,
          set2Team1: xmlMatch?.Sets?.Set?.[1]?.Team1,
          set2Team2: xmlMatch?.Sets?.Set?.[1]?.Team2,
          set3Team1: xmlMatch?.Sets?.Set?.[2]?.Team1,
          set3Team2: xmlMatch?.Sets?.Set?.[2]?.Team2,
        });
      } else {
        // Ensure visualCode is set if it wasn't before (prevents future lookup issues)
        if (!game.visualCode && xmlMatch.Code) {
          game.visualCode = xmlMatch.Code;
        }

        if (game.playedAt == null && encounter.date != null) {
          game.playedAt = encounter.date;
        }

        if (game.order == null && xmlMatch.MatchOrder != null) {
          game.order = xmlMatch.MatchOrder;
        }

        if (game.round == null && xmlMatch.RoundName != null) {
          game.round = xmlMatch.RoundName;
        }

        if (game.winner != reverseMapWinnerValue(xmlMatch.Winner)) {
          // Toernooi sends Winner=0 for scheduled-but-not-yet-played games.
          // Treat that as "no data" — don't overwrite a locally-entered winner
          // with the NOT_YET_PLAYED sentinel. Only overwrite when toernooi
          // reports a real outcome (Winner > 0) or when local is empty.
          const hasToernooiWinner = xmlMatch.Winner != null && xmlMatch.Winner !== 0;
          if (hasToernooiWinner || game.winner == null) {
            game.winner = reverseMapWinnerValue(xmlMatch.Winner);
          }
        }

        // Only update set scores if toernooi.nl has data or if our system has no data
        // This prevents overwriting existing scores with empty data from toernooi.nl
        if (game.set1Team1 != xmlMatch?.Sets?.Set?.[0]?.Team1) {
          // Only update if toernooi.nl has data OR if we have no existing data
          if (xmlMatch?.Sets?.Set?.[0]?.Team1 != null || game.set1Team1 == null) {
            game.set1Team1 = xmlMatch?.Sets?.Set?.[0]?.Team1;
          }
        }

        if (game.set1Team2 != xmlMatch?.Sets?.Set?.[0]?.Team2) {
          if (xmlMatch?.Sets?.Set?.[0]?.Team2 != null || game.set1Team2 == null) {
            game.set1Team2 = xmlMatch?.Sets?.Set?.[0]?.Team2;
          }
        }

        if (game.set2Team1 != xmlMatch?.Sets?.Set?.[1]?.Team1) {
          if (xmlMatch?.Sets?.Set?.[1]?.Team1 != null || game.set2Team1 == null) {
            game.set2Team1 = xmlMatch?.Sets?.Set?.[1]?.Team1;
          }
        }

        if (game.set2Team2 != xmlMatch?.Sets?.Set?.[1]?.Team2) {
          if (xmlMatch?.Sets?.Set?.[1]?.Team2 != null || game.set2Team2 == null) {
            game.set2Team2 = xmlMatch?.Sets?.Set?.[1]?.Team2;
          }
        }

        if (game.set3Team1 != xmlMatch?.Sets?.Set?.[2]?.Team1) {
          if (xmlMatch?.Sets?.Set?.[2]?.Team1 != null || game.set3Team1 == null) {
            game.set3Team1 = xmlMatch?.Sets?.Set?.[2]?.Team1;
          }
        }

        if (game.set3Team2 != xmlMatch?.Sets?.Set?.[2]?.Team2) {
          if (xmlMatch?.Sets?.Set?.[2]?.Team2 != null || game.set3Team2 == null) {
            game.set3Team2 = xmlMatch?.Sets?.Set?.[2]?.Team2;
          }
        }

        // Only overwrite status when toernooi has a confirmed outcome:
        // either a real Winner (played) or an explicit non-Normal ScoreStatus
        // (walkover / retirement / disqualified / no-match). Otherwise leave
        // local status alone — a default Normal from an unplayed toernooi
        // slot must not override a locally-entered Walkover/Retirement.
        const hasToernooiOutcome =
          (xmlMatch.Winner != null && xmlMatch.Winner !== 0) ||
          xmlMatch.ScoreStatus !== XmlScoreStatus.Normal;
        if (game.status !== gameStatus && (hasToernooiOutcome || game.status == null)) {
          game.status = gameStatus;
        }
      }

      if (game.changed()) {
        // Without hooks: the Game hook recalculates the encounter score after
        // every save (two queries each); it is done once below (BAD-416, D5).
        await game.save({ transaction: this.transaction, hooks: false });
        gamesSaved = true;
      }

      // Only rewrite the player memberships if the game had no winner BEFORE
      // this sync; a game with a winner already has them. Checked before the
      // ranking lookups, which are only needed for the rewrite (BAD-416, D4).
      if (originalWinner == null || originalWinner === 0) {
        toWrite.push({ game, slots: this._gamePlayerSlots(xmlMatch) });
      } else {
        this.logger.debug(
          `Skipping player membership update for game ${game.id} - game already had winner: ${originalWinner}`
        );
      }
    }

    await this._writeGamePlayers(toWrite, encounter);

    // What the Game hook (Game.onUpdate) did after each save, once per encounter.
    // Like the hook, on a fresh copy of the encounter: game generation's hooks
    // may have changed its score in this transaction, and the copy the steps
    // share keeps the encounter step's score for the standings.
    if (gamesSaved) {
      const current = await EncounterCompetition.findByPk(encounter.id, {
        transaction: this.transaction,
      });
      if (current && current.finished === false) {
        await Game.updateEncounterScore(current, { transaction: this.transaction });
      }
    }

    // Note: we intentionally do NOT delete games with visualCode == null here.
    // Those are local slots (created by generateGames or entered manually) and
    // must persist to maintain the "always 8 games per encounter" invariant.
    // If a game was synced before (has visualCode) and no longer matches a
    // toernooi entry, it is left as-is rather than destroyed — deletion of
    // orphaned synced games happens in _destroyEncounters at the encounter
    // level, not here.

    this._games = this._games.concat(games);
  }

  /**
   * The players Visual lists for a game, by team and position. A doubles
   * partner equal to the first player of the team is left out.
   */
  private _gamePlayerSlots(xmlMatch: XmlMatch): GamePlayersToWrite["slots"] {
    const team1player1 = this._getPlayer(xmlMatch?.Team1?.Player1);
    const team1player2 = this._getPlayer(xmlMatch?.Team1?.Player2);
    const team2player1 = this._getPlayer(xmlMatch?.Team2?.Player1);
    const team2player2 = this._getPlayer(xmlMatch?.Team2?.Player2);

    const slots: GamePlayersToWrite["slots"] = [];
    if (team1player1) {
      slots.push({ team: 1, player: 1, dbPlayer: team1player1 });
    }
    if (team1player2 && team1player2.id !== team1player1?.id) {
      slots.push({ team: 1, player: 2, dbPlayer: team1player2 });
    }
    if (team2player1) {
      slots.push({ team: 2, player: 1, dbPlayer: team2player1 });
    }
    if (team2player2 && team2player2.id !== team2player1?.id) {
      slots.push({ team: 2, player: 2, dbPlayer: team2player2 });
    }
    return slots;
  }

  /**
   * Rewrites the player memberships of the given games of one encounter. The
   * players' ranking places are looked up in one query per play date, instead
   * of one query per player per game (BAD-416, D4).
   */
  private async _writeGamePlayers(toWrite: GamePlayersToWrite[], encounter: EncounterCompetition) {
    if (toWrite.length === 0) {
      return;
    }
    const system = this._system;
    if (!system) {
      throw new Error("No ranking system");
    }

    // Every game has a play date here: the merge fills it from the encounter.
    // A place counts when it was published on or before the game's Brussels
    // calendar date (the spec 039 lookup). The old per-player query compared
    // instants (rankingDate <= playedAt), as RankingPlace.updateGameRanking
    // still does; they differ only for a place published later on the day
    // of the game. Publications are dated at midnight.
    const playDate = (game: Game) => toCalendarDate(new Date(game.playedAt ?? encounter.date));
    const placesByDate = new Map<string, Map<string, LatestRankingPlace>>();
    for (const date of new Set(toWrite.map(({ game }) => playDate(game)))) {
      const playerIds = [
        ...new Set(
          toWrite
            .filter(({ game }) => playDate(game) === date)
            .flatMap(({ slots }) => slots.map((slot) => slot.dbPlayer.id))
        ),
      ];
      placesByDate.set(
        date,
        await findLatestRankingPlaces({
          playerIds,
          systemId: system.id,
          onOrBefore: date,
          transaction: this.transaction,
        })
      );
    }

    for (const { game, slots } of toWrite) {
      const places = placesByDate.get(playDate(game));
      game.players = [];
      const memberships = slots.map(({ team, player, dbPlayer }) => {
        const found = places?.get(dbPlayer.id);
        // getRankingProtected changes the object it gets: pass a copy, the
        // same place is used for every game of the player.
        const place = getRankingProtected(
          found ? { single: found.single, double: found.double, mix: found.mix } : {},
          system
        );
        const gp = new GamePlayerMembership({
          gameId: game.id,
          playerId: dbPlayer.id,
          team,
          player,
          single: place.single,
          double: place.double,
          mix: place.mix,
          systemId: system.id,
        });
        game.players?.push({
          ...dbPlayer.toJSON(),
          GamePlayerMembership: gp,
        } as Player & { GamePlayerMembership: GamePlayerMembership });
        return gp.toJSON();
      });

      try {
        // First destroy any existing memberships to prevent duplicates
        await GamePlayerMembership.destroy({
          where: { gameId: game.id },
          transaction: this.transaction,
        });

        // Then create new memberships
        await GamePlayerMembership.bulkCreate(memberships, {
          transaction: this.transaction,
          updateOnDuplicate: ["single", "double", "mix"],
        });
      } catch (e) {
        this.logger.error(
          `Error on bulk create game player membership: ${e.message}, for game: ${game.id} and ${game.visualCode}`
        );
        throw e;
      }
    }
  }

  private _getGameType(type: XmlMatchTypeID): GameType {
    switch (type) {
      case XmlMatchTypeID.MS:
      case XmlMatchTypeID.WS:
      case XmlMatchTypeID.Single:
        return GameType.S;

      case XmlMatchTypeID.MD:
      case XmlMatchTypeID.WD:
        return GameType.D;

      case XmlMatchTypeID.XD:
      case XmlMatchTypeID.Double:
        return GameType.MX;

      default:
        throw new Error(`Type not found, ${type}`);
    }
  }

  private _getPlayer(player?: XmlPlayer): Player | undefined {
    if (!player) {
      return undefined;
    }

    let returnPlayer = this.players?.get(`${player?.MemberID}`);

    if ((returnPlayer ?? null) == null && (player ?? null) != null) {
      // Search our map for unkowns
      const corrected = correctWrongPlayers({
        firstName: player?.Firstname,
        lastName: player?.Lastname,
      });

      returnPlayer = [...(this.players?.values() ?? [])].find(
        (p) =>
          (p.firstName === corrected.firstName && p.lastName === corrected.lastName) ||
          (p.firstName === corrected.lastName && p.lastName === corrected.firstName)
      );
    }
    return returnPlayer;
  }
}
