const esbuild = require("esbuild");
const fs = require("node:fs/promises");
const path = require("node:path");

async function build() {
  const outdir = path.resolve(__dirname, "../../../build/playground");
  // Resolve the same full JSTS used by the Node engines, at build time instead
  // of in the browser. @turf/jsts itself exports only a reduced API.
  const jsts = require.resolve("jsts", {
    paths: [path.dirname(require.resolve("@turf/jsts"))],
  });
  await esbuild.build({
    entryPoints: {
      playground: path.join(__dirname, "playground.js"),
      engine: path.join(__dirname, "worker.js"),
    },
    outdir,
    bundle: true,
    platform: "browser",
    target: "es2022",
    minify: true,
    legalComments: "linked",
    plugins: [
      {
        name: "browser-jsts-resolution",
        setup(build) {
          build.onLoad(
            { filter: /[\\/]core[\\/](incrementalLoopLook|loopLook)\.js$/ },
            async ({ path: file }) => {
              const source = await fs.readFile(file, "utf8");
              const loader =
                "const path = require('node:path');\nconst jsts = require(require.resolve('jsts', { paths: [path.dirname(require.resolve('@turf/jsts'))] }));";
              if (!source.includes(loader))
                throw new Error(
                  `JSTS loader changed; update browser build: ${file}`,
                );
              return {
                contents: source.replace(
                  loader,
                  `const jsts = require(${JSON.stringify(jsts)});`,
                ),
                resolveDir: path.dirname(file),
                loader: "js",
              };
            },
          );
        },
      },
    ],
  });
  const template = await fs.readFile(
    path.join(__dirname, "index.html"),
    "utf8",
  );
  // Page identity belongs to the document, not its URL: hosts can remove .html.
  // Directory pages are real documents, not redirects back to pretty-URL targets.
  for (const [name, page] of [
    ["index", "primer"],
    ["playground", "lab"],
    ["notes", "notes"],
  ]) {
    const html = template.replace(
      '<html lang="en">',
      `<html lang="en" data-page="${page}">`,
    );
    await fs.writeFile(path.join(outdir, `${name}.html`), html);
    if (name !== "index") {
      const directory = path.join(outdir, name);
      await fs.mkdir(directory, { recursive: true });
      await fs.writeFile(
        path.join(directory, "index.html"),
        html.replace("<head>", '<head>\n    <base href="../" />'),
      );
    }
  }
  await fs.copyFile(
    path.join(__dirname, "style.css"),
    path.join(outdir, "style.css"),
  );
  await fs.copyFile(
    path.join(__dirname, "JSTS-LICENSE.txt"),
    path.join(outdir, "JSTS-LICENSE.txt"),
  );
  await fs.copyFile(
    path.join(path.dirname(jsts), "../README.md"),
    path.join(outdir, "JSTS-README.md"),
  );
  await fs.writeFile(path.join(outdir, ".nojekyll"), "");
  console.log(`Static site built: ${outdir}`);
  if (process.argv.includes("--serve")) {
    const preview = await esbuild.context({});
    const server = await preview.serve({
      servedir: outdir,
      host: "127.0.0.1",
      port: Number(process.env.PORT || 4173),
    });
    console.log(`Static preview: http://localhost:${server.port}`);
  }
}
build().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
