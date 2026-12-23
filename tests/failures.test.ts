import { beforeEach, expect, test } from "bun:test";
import { clearAudienceHealthLog, createAudienceHealthChecks } from "@absolutejs/audience/health";
import { AudienseError, audienseSource } from "../src/index";

const TOKEN = { access_token: "tok", expires_in: 3600 };
const REPORT = { id: "r1", audience_insights_id: "ins1", audience_influencers_id: "inf1", segments: [] };
type Route = number | unknown | (() => Response);
const source = (routes: Record<string, Route>) =>
  audienseSource({
    clientId: "cid",
    clientSecret: "csec",
    defaultBaselineId: "base1",
    now: () => 1000,
    fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      const key = `${init?.method ?? "GET"} ${String(url).replace("https://api.audiense.com/v1", "")}`;
      const route = routes[key];
      if (typeof route === "function") return (route as () => Response)();
      if (route === undefined) return new Response("not found", { status: 404 });
      if (typeof route === "number") return new Response("PRIVATE body", { status: route });
      return new Response(JSON.stringify(route));
    }) as unknown as typeof fetch,
  });
const profileRoutes = { "POST /login/token": TOKEN, "GET /reports/intelligence/r1": REPORT };

beforeEach(clearAudienceHealthLog);

test("a part Audiense doesn't have stays empty", async () => {
  const profile = await source(profileRoutes).getAudience("r1");
  expect(profile.demographics).toEqual({});
  expect(profile.affinities).toEqual([]);
});

test("a part that fails fails the profile, instead of looking empty", async () => {
  for (const status of [401, 403, 429, 503]) {
    const error = await source({ ...profileRoutes, "GET /audience_insights/ins1": status })
      .getAudience("r1")
      .then(() => undefined, (thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(AudienseError);
    expect(error).toMatchObject({ status });
    expect(String(error)).not.toContain("PRIVATE");
  }
});

test("timeouts, unreachable hosts and bad JSON are AudienseErrors with a cause", async () => {
  const timeout = (): Response => {
    throw new DOMException("The operation timed out.", "TimeoutError");
  };
  await expect(source({ "POST /login/token": timeout }).listAudiences()).rejects.toMatchObject({
    status: 0,
    message: "Audiense token request timed out",
  });
  const unreachable = (): Response => {
    throw new TypeError("fetch failed");
  };
  await expect(source({ "POST /login/token": unreachable }).listAudiences()).rejects.toMatchObject({
    message: "Audiense token request failed: unreachable",
  });
  const notJson = source({ "POST /login/token": () => new Response("<html>PRIVATE</html>") });
  await expect(notJson.listAudiences()).rejects.toMatchObject({
    status: 200,
    message: "Audiense token request failed: invalid JSON",
  });
});

test("every call is recorded for audience health; refused credentials fail at once", async () => {
  await source({ "POST /login/token": 401 }).listAudiences().catch(() => {});
  const [found] = createAudienceHealthChecks({ graceMs: 0 });
  const result = await found!.check();
  expect(result.status).toBe("fail");
  expect(result.observed?.failing).toEqual(["audiense:listAudiences"]);
});
