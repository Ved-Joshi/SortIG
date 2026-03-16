import "fake-indexeddb/auto";
import { beforeEach } from "vitest";
import { db } from "@/lib/db";

Object.defineProperty(window, "scrollTo", {
  value: () => {},
  writable: true,
  configurable: true,
});

beforeEach(async () => {
  await db.delete();
  await db.open();
});
