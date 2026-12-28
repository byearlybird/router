import { expect, test } from "bun:test";
import { Glob } from "bun";

// So that another framework can use it. A type-only import counts too.
test("imports nothing but Nano Stores", async () => {
  const packages = new Set<string>();
  for await (const file of new Glob("*.ts").scan(import.meta.dir)) {
    if (file.endsWith(".test.ts")) continue;
    const source = await Bun.file(`${import.meta.dir}/${file}`).text();
    for (const [, from] of source.matchAll(/from "([^."][^"]*)"/g)) {
      packages.add(from!);
    }
  }
  expect([...packages].sort()).toEqual(["@nanostores/router", "nanostores"]);
});
