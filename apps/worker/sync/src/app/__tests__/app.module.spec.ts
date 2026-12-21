import { isPublicController, moduleControllers } from "../../../../../../jest.module-controllers";

// Importing the module runs ConfigModule.forRoot, which validates the env; CI has no .env file.
const REQUIRED_ENV = {
  CLIENT_URL: "http://localhost:3000",
  AUTH0_ISSUER_URL: "https://auth.example.test",
  AUTH0_AUDIENCE: "test-audience",
  VR_API: "http://localhost:4000",
};

describe("WorkerSyncModule", () => {
  beforeAll(() => {
    for (const [key, value] of Object.entries(REQUIRED_ENV)) {
      process.env[key] ||= value;
    }
  });

  // The worker's HTTP port has no auth guard, so it may only serve routes that
  // are public anyway, also through the modules it imports (BAD-489). Queue
  // admin goes through the API's QueueResolver, which checks change:job.
  it("serves only public routes", async () => {
    const { WorkerSyncModule } = await import("../app.module");

    const guarded = (await moduleControllers(WorkerSyncModule))
      .filter((controller) => !isPublicController(controller))
      .map((controller) => controller.name);

    expect(guarded).toEqual([]);
  });
});
