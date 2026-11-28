import { expect, test } from "bun:test";
import { droppedLink, linkHealth } from "../src/collect";

const link = (environmentId: string, status: string) => ({ environmentId, label: environmentId, status });
const ago = (days: number) => new Date(Date.now() - days * 864e5).toISOString();

test("a link that was reachable and now is not counts as dropped", () => {
  expect(droppedLink({ links: [link("a", "reachable")] }, { links: [link("a", "unreachable")] })).toBe(true);
});

test("a link that stays down, or is new, is not a drop", () => {
  expect(droppedLink({ links: [link("a", "unreachable")] }, { links: [link("a", "unreachable")] })).toBe(false);
  expect(droppedLink(undefined, { links: [link("a", "unreachable")] })).toBe(false);
  expect(droppedLink({ links: [] }, { links: [link("a", "unreachable")] })).toBe(false);
});

test("health: unreachable, stale on old reach or an error, else ok", () => {
  expect(linkHealth({ status: "unreachable", lastReachedAt: ago(0) })).toBe("unreachable");
  expect(linkHealth({ status: "reachable", lastReachedAt: ago(4) })).toBe("stale");
  expect(linkHealth({ status: "reachable", lastReachedAt: ago(0), lastError: "did not answer" })).toBe("stale");
  expect(linkHealth({ status: "reachable", lastReachedAt: null })).toBe("stale");
  expect(linkHealth({ status: "reachable", lastReachedAt: ago(1) })).toBe("ok");
});
