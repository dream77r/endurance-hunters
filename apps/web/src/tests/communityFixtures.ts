import { afterEach, vi } from "vitest";

export const profile = { id: "p1", alias: "Mia" };
export const linked = { server: "https://club.example.org", connected: true, hub: false, pending: false, queued: 0, profile };
export const answer = (value: unknown, status = 200) => Response.json(value, { status });

export function mockCommunity(view: string, reply: (path: string, body: unknown, method: string) => Response | undefined,
  status: () => unknown = () => linked) {
  history.replaceState(null, "", "/community?view=" + view);
  const requests: { path: string; method: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = url.replace(/^\/api\/v1\/community\//, "");
    const method = init.method || "GET";
    const body = init.body && JSON.parse(String(init.body));
    requests.push({ path, method, body });
    if (path === "status") return answer(status());
    return reply(path, body, method) ?? answer({}, 404);
  });
  return requests;
}

afterEach(() => {
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
});
