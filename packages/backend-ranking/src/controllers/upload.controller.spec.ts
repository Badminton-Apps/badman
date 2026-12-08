import { UploadGuard } from "@badman/backend-utils";
import { MultipartFile } from "@fastify/multipart";
import { ConfigService } from "@nestjs/config";
import { GUARDS_METADATA } from "@nestjs/common/constants";
import { Test } from "@nestjs/testing";
import { EditRankingGuard } from "../guards";
import { UpdateRankingService } from "../services";
import { UploadRankingController } from "./upload.controller";

/**
 * Both ranking upload endpoints check login and `edit:ranking` before the
 * upload guard reads the file (BAD-433). The refusals themselves are in
 * `edit-ranking.guard.spec.ts`.
 */
describe("UploadRankingController (BAD-433)", () => {
  it.each(["preview", "process"] as const)(
    "%s authorizes with EditRankingGuard before UploadGuard",
    (method) => {
      expect(
        Reflect.getMetadata(GUARDS_METADATA, UploadRankingController.prototype[method])
      ).toEqual([EditRankingGuard, UploadGuard]);
    }
  );

  it("still previews an upload once the guards let it through", async () => {
    const module = await Test.createTestingModule({
      controllers: [UploadRankingController],
      providers: [
        { provide: UpdateRankingService, useValue: { processFileUpload: jest.fn() } },
        { provide: ConfigService, useValue: { get: jest.fn() } },
      ],
    })
      .overrideGuard(EditRankingGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(UploadGuard)
      .useValue({ canActivate: () => true })
      .compile();
    const controller = module.get(UploadRankingController);
    const rows = [
      { memberId: "1", role: "Competitiespeler" },
      { memberId: "2", role: "Recreant" },
    ];
    jest
      .spyOn(controller as unknown as { _readFile: () => Promise<unknown> }, "_readFile")
      .mockResolvedValue(rows);

    const preview = await controller.preview({} as MultipartFile);

    expect(preview).toEqual([
      ["memberId", "role", "firstName", "lastName", "single", "doubles", "mixed"],
      rows[0],
    ]);
  });
});
