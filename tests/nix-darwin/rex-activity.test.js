// nix-darwin/scripts/rex-activity.mjs sets what the Rex app does when a
// program reports a status. These tests cover the pure parts: the merge into
// the stored object, and the read of the stored value.
import { test, expect, describe } from "bun:test";
import {
  KEY,
  ON,
  SOUNDS,
  canonical,
  mergeStatuses,
  parseStored,
  plistValue,
} from "../../nix-darwin/scripts/rex-activity.mjs";

const base64 = (v) => Buffer.from(JSON.stringify(v), "utf8").toString("base64");

describe("mergeStatuses", () => {
  test("makes an entry with the Rex sound for each status when nothing is stored", () => {
    const { statuses, changed } = mergeStatuses({});
    expect(changed).toEqual(["blocked", "error", "done"]);
    expect(statuses).toEqual({
      blocked: { sound: "attention", ...ON },
      error: { sound: "error", ...ON },
      done: { sound: "success", ...ON },
    });
  });

  test("turns on a switch that is off, and reports only that status", () => {
    const stored = mergeStatuses({}).statuses;
    stored.done = { ...stored.done, playsSound: false };
    const { statuses, changed } = mergeStatuses(stored);
    expect(changed).toEqual(["done"]);
    expect(statuses.done.playsSound).toBe(true);
  });

  test("keeps the sound that the owner chose", () => {
    const { statuses } = mergeStatuses({ done: { sound: "tap", ...ON } });
    expect(statuses.done.sound).toBe("tap");
  });

  test("keeps a field that the script does not know", () => {
    const { statuses } = mergeStatuses({ error: { sound: "error", later: 3 } });
    expect(statuses.error.later).toBe(3);
  });

  test("does not touch the working status", () => {
    const working = { sound: "loading", isEnabled: false, playsSound: false };
    const { statuses, changed } = mergeStatuses({ working });
    expect(statuses.working).toEqual(working);
    expect(changed).not.toContain("working");
  });

  test("changes nothing on a second run", () => {
    const first = mergeStatuses({}).statuses;
    const { statuses, changed } = mergeStatuses(first);
    expect(changed).toEqual([]);
    expect(canonical(statuses)).toBe(canonical(first));
  });

  test("does not change the object that it reads", () => {
    const stored = { done: { sound: "tap", playsSound: false } };
    mergeStatuses(stored);
    expect(stored).toEqual({ done: { sound: "tap", playsSound: false } });
  });

  test("sets each status that has a Rex sound", () => {
    expect(Object.keys(SOUNDS)).toEqual(["blocked", "error", "done"]);
  });
});

describe("parseStored", () => {
  test("gives an empty object when the key is not stored", () => {
    expect(parseStored(null)).toEqual({});
  });

  test("reads the object from the data value", () => {
    const value = { done: { sound: "success", ...ON } };
    expect(parseStored(base64(value))).toEqual(value);
  });

  test("reads a data value that the export split over lines", () => {
    const text = base64({ done: { sound: "success", ...ON } });
    const split = `\n\t${text.slice(0, 20)}\n\t${text.slice(20)}\n\t`;
    expect(parseStored(split)).toEqual({ done: { sound: "success", ...ON } });
  });

  test("refuses a value that is not an object", () => {
    expect(() => parseStored(base64([]))).toThrow("is not an object");
    expect(() => parseStored(base64("text"))).toThrow("is not an object");
  });

  test("refuses a value that is not JSON", () => {
    expect(() => parseStored(Buffer.from("{", "utf8").toString("base64"))).toThrow();
  });
});

describe("plistValue", () => {
  const xml = `<dict>\n\t<key>${KEY}</key>\n\t<data>\n\tQUJD\n\t</data>\n\t<key>Other</key>\n\t<string>x</string>\n</dict>`;

  test("reads the data of the key", () => {
    expect(plistValue(xml, KEY, "data").trim()).toBe("QUJD");
  });

  test("gives null for a key that is not there", () => {
    expect(plistValue(xml, "Workspace.none", "data")).toBeNull();
  });
});
