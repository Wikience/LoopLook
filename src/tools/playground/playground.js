"use strict";
const $ = (id) => document.getElementById(id);
const NS = "http://www.w3.org/2000/svg";
function svg(tag, attrs, parent, text) {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs))
    node.setAttribute(key, value);
  if (text !== undefined) node.textContent = text;
  parent.append(node);
  return node;
}
let worker,
  workerFailure,
  nextRequest = 0;
const pending = new Map();
function compute(action, input) {
  if (workerFailure) return Promise.reject(workerFailure);
  if (!worker) {
    worker = new Worker(new URL("./engine.js", document.baseURI));
    worker.onmessage = ({ data }) => {
      const request = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) request.reject(new Error(data.error));
      else request.resolve(data.result);
    };
    worker.onerror = () => {
      workerFailure = new Error(
        "The computation worker could not run. Reload the page to retry.",
      );
      pending.forEach((request) => request.reject(workerFailure));
      pending.clear();
    };
  }
  return new Promise((resolve, reject) => {
    const id = nextRequest++;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, action, input });
  });
}
const page = document.documentElement.dataset.page || "primer";
$(page).hidden = false;
document.querySelector(`[data-page="${page}"]`).classList.add("active");
document.title = `${page === "lab" ? "Playground" : page === "notes" ? "Research notes" : "An interactive isoline primer"} — LoopLook`;

if (page === "primer") {
  let request = 0;
  async function cell() {
    const ticket = ++request;
    const level = Number($("cell-level").value),
      corner = Number($("cell-corner").value);
    $("cell-level-value").value = level.toFixed(2);
    $("cell-corner-value").value = corner.toFixed(2);
    try {
      const data = await compute("cell", { level, corner });
      if (ticket !== request) return;
      const root = $("cell-svg");
      root.replaceChildren();
      const p = (x, y) => [140 + x * 180, 35 + y * 180];
      const corners = [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ];
      const values = [corner, -1, 1, -1];
      corners.forEach(([x, y], i) => {
        const next = corners[(i + 1) % 4];
        svg(
          "polygon",
          {
            points: [p(x, y), p(...next), p(0.5, 0.5)]
              .map((v) => v.join(","))
              .join(" "),
            fill: i % 2 ? "#f1f3e9" : "#e7eee1",
            stroke: "#c9d3c4",
            "stroke-width": 1,
          },
          root,
        );
        const [cx, cy] = p(x, y);
        svg(
          "circle",
          { cx, cy, r: 7, fill: values[i] >= level ? "#24745e" : "#bd7133" },
          root,
        );
        svg(
          "text",
          {
            x: cx + (x ? 16 : -16),
            y: cy + 5,
            "text-anchor": x ? "start" : "end",
            fill: "#536359",
            "font-size": 13,
          },
          root,
          values[i].toFixed(2),
        );
      });
      svg("circle", { cx: 230, cy: 125, r: 4, fill: "#89948b" }, root);
      svg(
        "text",
        { x: 235, y: 148, fill: "#6f7c72", "font-size": 11 },
        root,
        `mean ${data.centre.toFixed(2)}`,
      );
      data.segments.forEach((s) => {
        const a = p(s.p1.lon, s.p1.lat),
          b = p(s.p2.lon, s.p2.lat);
        svg(
          "line",
          {
            x1: a[0],
            y1: a[1],
            x2: b[0],
            y2: b[1],
            stroke: "#24745e",
            "stroke-width": 4,
            "stroke-linecap": "round",
            "data-contour": "",
          },
          root,
        );
      });
      $("cell-explanation").textContent =
        `${data.segments.length} triangle segments at level ${level.toFixed(2)}. Green samples are on or above the level; amber samples are below. Coordinates are interpolated by CONREC.`;
    } catch (error) {
      $("cell-explanation").textContent = error.message;
    }
  }
  $("cell-level").addEventListener("input", cell);
  $("cell-corner").addEventListener("input", cell);
  cell();
}

if (page === "lab") {
  let state,
    busy = false,
    playing = false,
    selection = null,
    branchEdge = null;
  const requested = new URLSearchParams(location.search).get("example");
  if (["msl", "sp"].includes(requested)) $("example").value = requested;
  function stop() {
    playing = false;
    $("play").textContent = "▶ Play";
  }
  function controls() {
    ["reset", "example", "order", "finish", "step"].forEach((id) => {
      $(id).disabled = busy || playing;
    });
    $("step").disabled ||= !!state && state.cursor === state.total;
    $("finish").disabled ||= !!state && state.cursor === state.total;
    $("play").disabled =
      (busy && !playing) ||
      (!!state && state.cursor === state.total && !playing);
    const tile = state?.tiles.find((t) => t.key === $("tile-select").value);
    ["replace", "evict"].forEach((id) => {
      $(id).disabled = busy || playing || !tile?.loaded;
    });
    $("restore").disabled = busy || playing || !tile;
    $("download").disabled = !state || busy;
    $("tile-select").disabled = busy || playing;
  }
  async function run(action) {
    if (busy) return;
    busy = true;
    controls();
    $("error").hidden = true;
    try {
      const data =
        action === "reset"
          ? await compute("start", {
              example: $("example").value,
              order: $("order").value,
            })
          : await compute("action", {
              action,
              tile: $("tile-select").value,
            });
      state = data;
      selection = null;
      branchEdge = null;
      if (action === "reset") {
        $("tile-select").replaceChildren(
          ...state.tiles.map((t) => new Option(`Tile ${t.key}`, t.key)),
        );
      }
      if (state.lastTile !== null) $("tile-select").value = state.lastTile;
      render();
    } catch (error) {
      stop();
      $("error").textContent = error.message;
      $("error").hidden = false;
    } finally {
      busy = false;
      controls();
    }
  }
  function select(kind, index) {
    selection = { kind, index };
    branchEdge = null;
    draw();
    inspect();
  }
  function interactive(node, label, fn) {
    node.classList.add("selectable");
    node.setAttribute("tabindex", "0");
    node.setAttribute("role", "button");
    node.setAttribute("aria-label", label);
    node.addEventListener("click", fn);
    node.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        fn();
      }
    });
  }
  function draw() {
    const root = $("plot");
    root.replaceChildren();
    const scale = Math.min(760 / (state.cols - 1), 440 / (state.rows - 1));
    const ox = (900 - (state.cols - 1) * scale) / 2,
      oy = (570 - (state.rows - 1) * scale) / 2;
    const xy = (p) => [ox + p.lon * scale, oy + p.lat * scale];
    const line = (s, color, width, dash) => {
      const a = xy(s.p1),
        b = xy(s.p2);
      return svg(
        "line",
        {
          x1: a[0],
          y1: a[1],
          x2: b[0],
          y2: b[1],
          stroke: color,
          "stroke-width": width,
          "stroke-linecap": "round",
          ...(dash ? { "stroke-dasharray": dash } : {}),
        },
        root,
      );
    };
    if (state.grid && $("show-field").checked)
      state.grid.forEach((row, r) =>
        row.forEach((v, c) => {
          if (v === null) return;
          const t = Math.max(
            0,
            Math.min(1, (v - state.min) / (state.max - state.min || 1)),
          );
          svg(
            "rect",
            {
              x: ox + Math.max(0, c - 0.5) * scale,
              y: oy + Math.max(0, r - 0.5) * scale,
              width: (c === 0 || c === state.cols - 1 ? 0.5 : 1) * scale + 0.2,
              height: (r === 0 || r === state.rows - 1 ? 0.5 : 1) * scale + 0.2,
              fill: `hsl(${45 + t * 95} ${20 + t * 8}% ${94 - t * 20}%)`,
            },
            root,
          );
        }),
      );
    state.tiles.forEach((tile, index) => {
      const selected = $("tile-select").value === tile.key;
      const node = svg(
        "rect",
        {
          x: ox + Math.max(0, tile.x - 0.5) * scale,
          y: oy + Math.max(0, tile.y - 0.5) * scale,
          width:
            (Math.min(state.cols - 1, tile.x + tile.width - 0.5) -
              Math.max(0, tile.x - 0.5)) *
            scale,
          height:
            (Math.min(state.rows - 1, tile.y + tile.height - 0.5) -
              Math.max(0, tile.y - 0.5)) *
            scale,
          fill: tile.loaded ? "transparent" : "#eef0e8",
          "fill-opacity": tile.loaded ? 0 : 0.8,
          stroke: selected ? "#bd7133" : "#c5cfc0",
          "stroke-width": selected ? 2 : 1,
          "stroke-dasharray": tile.loaded ? "" : "4 5",
        },
        root,
      );
      interactive(
        node,
        `Tile ${tile.key}, ${tile.loaded ? "loaded" : "not present"}`,
        () => {
          $("tile-select").value = tile.key;
          select("tile", index);
          controls();
        },
      );
    });
    if ($("show-segments").checked)
      state.result.residualSegments.forEach((s) => line(s, "#7d8d82", 1.6));
    const path = (points) =>
      points.map((p, i) => `${i ? "L" : "M"}${xy(p).join(",")}`).join(" ");
    if ($("show-candidates").checked)
      state.result.candidates
        .filter((r) => r.status !== "accepted")
        .forEach((r) =>
          svg(
            "path",
            {
              d: path(r.points),
              fill: "none",
              stroke: "#bd7133",
              "stroke-width": 2,
              "stroke-dasharray": "5 5",
              opacity: 0.6,
            },
            root,
          ),
        );
    state.result.rings.forEach((r) => {
      const node = svg(
        "path",
        {
          d: path(r.points),
          fill: "#24745e",
          "fill-opacity": 0.055,
          stroke: "#24745e",
          "stroke-width": 3,
          "stroke-linejoin": "round",
        },
        root,
      );
      interactive(node, `Accepted boundary, ${r.segmentIds.length} edges`, () =>
        select(
          "candidate",
          state.result.candidates.findIndex((c) => c.id === r.id),
        ),
      );
    });
    const fork =
      selection?.kind === "fork" && state.result.forks[selection.index];
    if (fork)
      state.segments
        .filter((s) => fork.prefixSegmentIds.includes(s.id))
        .forEach((s) => line(s, "#375b8c", 4));
    if (fork)
      state.segments
        .filter((s) => fork.candidateSegmentIds.includes(s.id))
        .forEach((s) => line(s, "#bd7133", s.id === branchEdge ? 7 : 4));
    if ($("show-forks").checked) {
      const seen = new Set();
      state.result.forks.forEach((fork, index) => {
        const key = `${fork.at.lon},${fork.at.lat}`;
        if (seen.has(key)) return;
        seen.add(key);
        const [cx, cy] = xy(fork.at);
        const node = svg(
          "circle",
          {
            cx,
            cy,
            r: 6,
            fill: "#bd7133",
            stroke: "#fffef9",
            "stroke-width": 2,
          },
          root,
        );
        interactive(node, `Junction at ${key}`, () => select("fork", index));
      });
    }
    if (selection?.kind === "candidate") {
      const r = state.result.candidates[selection.index];
      if (r)
        svg(
          "path",
          {
            d: path(r.points),
            fill: "none",
            stroke: "#bd7133",
            "stroke-width": 5,
            "pointer-events": "none",
          },
          root,
        );
    }
    svg(
      "text",
      {
        x: ox,
        y: oy + (state.rows - 1) * scale + 30,
        fill: "#6f7c72",
        "font-size": 11,
      },
      root,
      `${state.example.toUpperCase()} · Level ${state.level} Pa · ${state.rows} × ${state.cols} samples`,
    );
    $("empty-hint").hidden = state.tiles.some((t) => t.loaded);
  }
  function inspect() {
    const box = $("inspection");
    box.replaceChildren();
    const heading = document.createElement("h3"),
      text = document.createElement("p");
    box.append(heading, text);
    if (selection?.kind === "candidate") {
      const r = state.result.candidates[selection.index];
      heading.textContent = `Boundary ${selection.index + 1} · ${r.status}`;
      const evidence = r.scalarEvidence;
      const pruned = new Set(
        state.result.pruning
          .filter((p) => p.ringId === r.id)
          .flatMap((p) => p.outsideSegmentIds),
      );
      text.textContent = `${r.segmentIds.length} source edges. ${r.valid ? "Geometrically valid." : "Geometrically invalid."} ${r.provisional ? "Provisional: declared arrivals incomplete." : "Declared arrivals complete."} ${evidence ? `Bounded side: ${evidence.interiorSide}. ${evidence.unknownVertices.length} unknown and ${evidence.incompatibleVertices.length} incompatible evidence entries.` : "Geometry-only acceptance; no scalar evidence."} ${pruned.size ? `${pruned.size} outside-tail edges excluded from loop histories, but retained in the source graph.` : ""}`;
    } else if (selection?.kind === "fork") {
      const fork = state.result.forks[selection.index];
      heading.textContent = `Junction (${fork.at.lon}, ${fork.at.lat})`;
      text.textContent = `${fork.prefixSegmentIds.length} prefix edges (blue), ${fork.candidateSegmentIds.length} eligible next edges (amber) in this history. Other histories can reach this coordinate with different choices. Select an edge to highlight it; this does not force the engine's decision.`;
      const options = document.createElement("div");
      options.className = "branch-options";
      box.append(options);
      fork.candidateSegmentIds.forEach((id, i) => {
        const b = document.createElement("button");
        b.textContent = `Edge ${i + 1}`;
        b.className = id === branchEdge ? "active" : "";
        b.onclick = () => {
          branchEdge = id;
          draw();
          inspect();
        };
        options.append(b);
      });
    } else {
      const t = state.tiles.find((t) => t.key === $("tile-select").value);
      heading.textContent = `Tile ${t.key}`;
      text.textContent = `${t.loaded ? (t.changed ? "Replacement active." : "Original source present.") : "Source absent."} Raise its values, evict it, or restore the original samples. Only supported whole cells are extracted.`;
    }
    document
      .querySelectorAll("#candidate-list button")
      .forEach((b, i) =>
        b.classList.toggle(
          "selected",
          selection?.kind === "candidate" && i === selection.index,
        ),
      );
  }
  function render() {
    const r = state.result,
      loaded = state.tiles.filter((t) => t.loaded).length;
    $("tile-count").textContent = `${loaded} / ${state.total}`;
    $("source-label").textContent = "tiles present";
    $("replace").textContent = "Raise values";
    $("ring-count").textContent = r.rings.length;
    $("edge-count").textContent = r.residualSegments.length;
    $("version-count").textContent = r.exploration.liveStates;
    $("revision").textContent = String(state.revision).padStart(2, "0");
    $("coverage").textContent = r.contextComplete
      ? "Declared coverage complete"
      : "Incomplete · accepted rings provisional";
    $("coverage").classList.toggle("complete", r.contextComplete);
    $("integrity").textContent =
      `${r.accounting.representedEdges} / ${r.accounting.sourceEdges} source edges accounted for${r.exploration.resourceLimited ? " · search budget reached" : ""}`;
    $("integrity").classList.toggle(
      "warning",
      !!r.accounting.missingEdges || r.exploration.resourceLimited,
    );
    $("candidate-count").textContent = r.candidates.length;
    $("candidate-list").replaceChildren();
    r.candidates.forEach((c, index) => {
      const b = document.createElement("button");
      b.textContent = `Boundary ${index + 1} · ${c.segmentIds.length} edges`;
      const status = document.createElement("span");
      status.className = `status ${c.status}`;
      status.textContent = c.status;
      b.append(status);
      b.onclick = () => select("candidate", index);
      $("candidate-list").append(b);
    });
    if (!r.candidates.length) {
      const p = document.createElement("p");
      p.textContent =
        "No closed candidates yet. Open source geometry is retained.";
      $("candidate-list").append(p);
    }
    $("event-number").textContent =
      `STEP ${String(state.revision).padStart(2, "0")}`;
    $("event-message").textContent = state.message;
    const percent = Math.round((state.cursor / state.total) * 100);
    $("progress-text").textContent = `${percent}% arrivals`;
    $("progress").style.width = `${percent}%`;
    $("provenance").textContent = state.provenance;
    draw();
    inspect();
  }
  ["reset", "step", "finish", "replace", "evict", "restore"].forEach(
    (id) =>
      ($(id).onclick = async () => {
        stop();
        if (id === "finish") {
          playing = true;
          $("play").textContent = "Ⅱ Pause";
          controls();
          while (playing && state.cursor < state.total) {
            await run("next");
          }
          stop();
          controls();
        } else await run(id === "step" ? "next" : id);
      }),
  );
  $("play").onclick = async () => {
    if (playing) {
      stop();
      controls();
      return;
    }
    playing = true;
    $("play").textContent = "Ⅱ Pause";
    controls();
    while (playing && state.cursor < state.total) {
      await run("next");
      if (playing) await new Promise((resolve) => setTimeout(resolve, 650));
    }
    stop();
    controls();
  };
  ["example", "order"].forEach(
    (id) =>
      ($(id).onchange = () => {
        stop();
        run("reset");
      }),
  );
  ["show-field", "show-segments", "show-candidates", "show-forks"].forEach(
    (id) => ($(id).onchange = draw),
  );
  $("tile-select").onchange = () => {
    selection = null;
    branchEdge = null;
    draw();
    inspect();
    controls();
  };
  $("download").onclick = () => {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(state.geojson, null, 2)], {
        type: "application/geo+json",
      }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = `looplook-${state.example}-step-${state.revision}.geojson`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  run("reset");
}

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
