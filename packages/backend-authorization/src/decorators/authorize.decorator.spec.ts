import "reflect-metadata";
import { Permission } from "../permissions";
import { globalClaim } from "../policies";
import {
  Authenticated,
  Authorize,
  LoggedIn,
  POLICY_META_KEY,
  PolicyMeta,
  Public,
} from "./authorize.decorator";

function metaOf(target: object): PolicyMeta | undefined {
  return Reflect.getMetadata(POLICY_META_KEY, target);
}

describe("authorization markers", () => {
  it("@Authorize stores its policies on the handler", () => {
    const policy = globalClaim(Permission.EditFaq);
    class Resolver {
      @Authorize(policy)
      update() {
        return true;
      }
    }

    expect(metaOf(Resolver.prototype.update)).toEqual({ kind: "authorize", policies: [policy] });
  });

  it("@Public, @LoggedIn and @Authenticated store their kind", () => {
    class Resolver {
      @Public()
      calendar() {
        return true;
      }

      @LoggedIn()
      markRead() {
        return true;
      }

      @Authenticated()
      claim() {
        return true;
      }
    }

    expect(metaOf(Resolver.prototype.calendar)).toEqual({ kind: "public" });
    expect(metaOf(Resolver.prototype.markRead)).toEqual({ kind: "loggedIn" });
    expect(metaOf(Resolver.prototype.claim)).toEqual({ kind: "authenticated" });
  });

  it("can mark a whole class", () => {
    @Public()
    class Controller {
      version() {
        return "1";
      }
    }

    expect(metaOf(Controller)).toEqual({ kind: "public" });
  });

  it("refuses @Authorize without a policy", () => {
    expect(() => Authorize()).toThrow("@Authorize needs at least one policy");
  });

  it("refuses two markers on one handler", () => {
    expect(() => {
      class Resolver {
        @Public()
        @Authorize(globalClaim(Permission.EditFaq))
        update() {
          return true;
        }
      }
      return Resolver;
    }).toThrow("update already has an authorization marker");
  });
});
