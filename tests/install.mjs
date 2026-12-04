import assert from "node:assert/strict";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const repo = new URL("../", import.meta.url);
const temp = await mkdtemp(join(tmpdir(), "magpie-install-"));
try {
  const project = join(temp, "project"), bin = join(temp, "bin");
  await mkdir(project);
  await mkdir(bin);
  await copyFile(new URL("install.sh", repo), join(project, "install.sh"));
  for (const path of ["mods", "layouts", "tests", "LICENSE", "3rd-party-license.md"]) {
    await symlink(new URL(path, repo), join(project, path));
  }
  // Stub only the running window; all validation, copying and props merging stay real.
  const app = join(bin, "herdr-app");
  await writeFile(app, `#!/bin/sh
set -eu
if [ "$1" = "do" ] && [ "$2" = "layout.set" ]; then
  printf '%s\\n' "$4" > "$HERDR_APP_HOME/layouts/Magpie.json"
fi
if [ "$1" = "status" ]; then printf '%s\\n' '{"errors":[]}'; fi
`);
  await chmod(app, 0o755);

  async function fixture(source, modified = false) {
    const config = join(temp, source + (modified ? "-modified" : ""));
    const original = `// mods/${source}/foot-left.svg\n`;
    await mkdir(join(config, "mods", source), { recursive: true });
    await mkdir(join(config, "mods/magpie-tabs"), { recursive: true });
    await mkdir(join(config, "layouts"));
    await writeFile(join(config, "mods", source, "main.js"), original);
    await writeFile(join(config, "mods/magpie-tabs/mod.json"), JSON.stringify({ cloned_from: { name: source } }));
    const main = original.replaceAll(`mods/${source}/`, "mods/magpie-tabs/") + (modified ? "// user edit\n" : "");
    await writeFile(join(config, "mods/magpie-tabs/main.js"), main);
    await copyFile(new URL("layouts/Magpie.json", repo), join(config, "layouts/Magpie.json"));
    const result = spawnSync("sh", [join(project, "install.sh")], {
      env: { ...process.env, HERDR_APP_HOME: config, PATH: bin + ":" + process.env.PATH },
      encoding: "utf8",
      timeout: 60000,
    });
    assert.ifError(result.error);
    if (modified) {
      assert.notEqual(result.status, 0, "a modified clone must be refused");
      assert.match(result.stderr, /Refusing to overwrite existing mod/);
      assert.equal(await readFile(join(config, "mods/magpie-tabs/main.js"), "utf8"), main);
      return;
    }
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const layout = JSON.parse(await readFile(join(config, "layouts/Magpie.json"), "utf8"));
    function routing(node) {
      if (node.id === "routing") return node;
      return (node.children ?? []).map(routing).find(Boolean);
    }
    assert.equal(routing(layout).content.props.bare, true, "the detected Python path must preserve bare mode");
    assert(routing(layout).content.props.python.startsWith("/"));
    const metadata = JSON.parse(await readFile(join(config, "mods/magpie-tabs/mod.json"), "utf8"));
    assert.equal(metadata.cloned_from.name, "sheet-tabs");
    assert.equal(metadata.cloned_from.version, "0.1.20");
  }
  await fixture("sheet-tabs");
  await fixture("tabs");
  await fixture("sheet-tabs", true);
  console.log("Installer self-check passed (untouched sheet-tabs/tabs clones, bare props preserved, modified clone refused).");
} finally {
  await rm(temp, { recursive: true, force: true });
}
