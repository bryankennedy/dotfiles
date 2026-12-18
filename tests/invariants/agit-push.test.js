// The PR push path for the agent account, held in place (DOT-54).
//
// The agent session pushes to the forge as `talos`, and the forge refuses a
// branch push from that account (infrastructure INFRA-290). The only PR path
// is an AGit push to `refs/for/main`. These checks keep that command in the
// instructions that agents read, so a later edit cannot drop it.
import { test, expect, describe } from "bun:test";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");

const AGIT = "git push origin HEAD:refs/for/main -o topic=";

describe("AGit PR path", () => {
  for (const file of ["AGENTS.md", "_agent/rules/global.md"]) {
    test(`${file} names the AGit push to refs/for/main`, () => {
      const text = read(file);
      expect(text, `${file} no longer holds refs/for/main`).toContain("refs/for/main");
      expect(text, `${file} no longer holds the AGit command`).toContain(AGIT);
    });

    test(`${file} says that a branch push fails`, () => {
      expect(read(file)).toMatch(/push of `act\/<KEY>` fails/);
    });
  }
});
