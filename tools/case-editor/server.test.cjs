const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  model,
  patch,
  validate,
  annotate,
  editorPage,
  createEditorServer,
} = require("./server.cjs");
test("edits preserve templates, attributes and all surrounding bytes", () => {
  const raw = `{% set x = '<p>Template value</p>' %}\n<h2>Раздел</h2><p class="intro">Текст <strong>важный</strong> &nbsp; здесь.</p>\n{{ thing }}<p>Ещё текст</p>`;
  const m = model(raw);
  assert.equal(m.blocks.length, 3);
  const b = m.blocks[1];
  const html = "Новый <strong>текст</strong>.";
  assert.equal(
    patch(m, [{ id: b.id, html }]),
    raw.slice(0, b.start) + html + raw.slice(b.end),
  );
  assert.equal(patch(m, []), raw);
  assert.equal(
    patch(m, [
      { id: m.blocks[2].id, html: "Последний" },
      { id: b.id, html },
    ]),
    raw.slice(0, b.start) +
      html +
      raw.slice(b.end, m.blocks[2].start) +
      "Последний" +
      raw.slice(m.blocks[2].end),
  );
});
test("rejects scripts, new attributes, template injections and duplicate blocks", () => {
  for (const html of [
    "<script>alert(1)</script>",
    '<span onclick="alert(1)">x</span>',
    "{{ secret }}",
    '{% include "file" %}',
  ])
    assert.throws(() => validate(html, "text"));
  const m = model("<p>text</p>");
  assert.throws(() =>
    patch(m, [
      { id: m.blocks[0].id, html: "a" },
      { id: m.blocks[0].id, html: "b" },
    ]),
  );
  assert.throws(() => patch(m, [{ id: "wrong", html: "a" }]));
});
test("all case blocks support an unchanged round trip", () => {
  const m = model();
  assert.ok(m.blocks.length > 100);
  assert.equal(
    patch(
      m,
      m.blocks.map((b) => ({ id: b.id, html: b.html })),
    ),
    m.raw,
  );
  for (let i = 1; i < m.blocks.length; i++)
    assert.ok(m.blocks[i].start > m.blocks[i - 1].end);
});

test("inline editing maps repeated text to separate source ranges", () => {
  const raw = "<p>Раз</p><p>Раз</p>";
  assert.equal(
    annotate(raw),
    '<p data-case-edit="3">Раз</p><p data-case-edit="13">Раз</p>',
  );
  assert.equal(
    patch(model(raw), [{ id: "13", html: "Два" }]),
    "<p>Раз</p><p>Два</p>",
  );
});

test("section navigation stays clickable while module descriptions are editable", () => {
  const raw =
    '<div class="title-nav-item"><a href="#module">Модуль</a></div><div class="summary">Описание</div>';
  const marked = annotate(raw);
  assert.ok(
    marked.startsWith(
      '<div class="title-nav-item"><a href="#module">Модуль</a></div>',
    ),
  );
  assert.equal((marked.match(/ data-case-edit=/g) || []).length, 1);
});

test("inline preview leaves template code and container structure untouched", () => {
  const raw = `{% set x = '<p>Не текст страницы</p>' %}<div class="outer"><p title="a > b">Текст <strong>жирный</strong>.</p></div><div class="summary">Описание<br>модуля</div><p>{{ dynamic }}</p>`;
  const marked = annotate(raw);
  assert.equal(marked.replace(/ data-case-edit="\d+"/g, ""), raw);
  assert.equal((marked.match(/ data-case-edit=/g) || []).length, 2);
  const first = model(raw).blocks[0];
  assert.equal(first.html, "Текст <strong>жирный</strong>.");
});

test("saving inline text backs up the source and rejects stale or unauthorised writes", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "case-inline-test-"));
  const sourcePath = path.join(dir, "source.html");
  const outputPath = path.join(dir, "site");
  const backupDir = path.join(dir, "backups");
  const pagePath = path.join(outputPath, "projects/inappstory/index.html");
  const original =
    '<html><head></head><body><p class="intro">Первый <strong>текст</strong>.</p></body></html>';
  fs.writeFileSync(sourcePath, original);
  let failBuild = false;
  const build = () => {
    if (failBuild) throw Error("Failed build");
    fs.mkdirSync(path.dirname(pagePath), { recursive: true });
    const raw = fs.readFileSync(sourcePath, "utf8");
    fs.writeFileSync(pagePath, editorPage(annotate(raw), model(raw).version));
  };
  build();
  const server = createEditorServer({
    sourcePath,
    outputPath,
    backupDir,
    build,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const read = async () => (await fetch(origin + "/api/case")).json();
  const send = (data, headers = {}) =>
    fetch(origin + "/api/apply", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        "X-Editor-Token": data.token,
        ...headers,
      },
      body: JSON.stringify(data),
    });
  const initial = await read();
  const changes = [
    { id: initial.blocks[0].id, html: "Новый <strong>текст</strong>." },
  ];
  const denied = await send(
    { ...initial, changes },
    { Origin: "https://other.example" },
  );
  assert.equal(denied.status, 403);
  assert.equal(fs.readFileSync(sourcePath, "utf8"), original);
  const saved = await send({ ...initial, changes });
  assert.equal(saved.status, 200);
  assert.equal(
    fs.readFileSync(sourcePath, "utf8"),
    original.replace("Первый", "Новый"),
  );
  assert.equal(
    fs.readFileSync(path.join(backupDir, fs.readdirSync(backupDir)[0]), "utf8"),
    original,
  );
  const stale = await send({ ...initial, changes });
  assert.equal(stale.status, 409);
  assert.equal(
    fs.readFileSync(sourcePath, "utf8"),
    original.replace("Первый", "Новый"),
  );
  const current = await read();
  failBuild = true;
  const failed = await send({
    ...current,
    changes: [{ id: current.blocks[0].id, html: "Не сохранять" }],
  });
  assert.equal(failed.status, 500);
  assert.equal(
    fs.readFileSync(sourcePath, "utf8"),
    original.replace("Первый", "Новый"),
  );
});

test("the inline player can fetch video ranges and Russian captions", async (t) => {
  const outputPath = fs.mkdtempSync(path.join(os.tmpdir(), "case-video-"));
  fs.writeFileSync(path.join(outputPath, "clip.mp4"), "abcdef");
  fs.writeFileSync(path.join(outputPath, "clip.vtt"), "WEBVTT\n");
  const server = createEditorServer({ outputPath });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(outputPath, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}/clip`;
  for (const [range, status, contentRange, text] of [
    [null, 200, null, "abcdef"],
    ["bytes=0-1", 206, "bytes 0-1/6", "ab"],
    ["bytes=2-", 206, "bytes 2-5/6", "cdef"],
    ["bytes=-2", 206, "bytes 4-5/6", "ef"],
    ["bytes=6-", 416, "bytes */6", ""],
  ]) {
    const r = await fetch(base + ".mp4", { headers: range ? { range } : {} });
    assert.equal(r.status, status);
    assert.equal(r.headers.get("content-range"), contentRange);
    assert.equal(await r.text(), text);
  }
  const captions = await fetch(base + ".vtt");
  assert.match(captions.headers.get("content-type"), /^text\/vtt/);
});

test("Russian word comparison returns original offsets, ignores layout spaces and bounds large edits", () => {
  const { caseWordDiff } = require("./diff.js");
  function words(before, after) {
    return caseWordDiff(before, after).map((spans, i) =>
      spans.map(([from, to]) => [before, after][i].slice(from, to)),
    );
  }
  assert.deepEqual(words("Соня и студия", "Соня\u00a0и\n  студия"), [[], []]);
  assert.deepEqual(words("Это Соня?", "А это Соня!"), [
    ["Это", "?"],
    ["А это", "!"],
  ]);
  assert.deepEqual(words("Найти клиента", "Найти нового клиента"), [
    [],
    ["нового"],
  ]);
  assert.deepEqual(words("Найти клиента", ""), [["Найти клиента"], []]);
  assert.deepEqual(words("👋 Найти и найти", "👋 Найти и связаться"), [
    ["найти"],
    ["связаться"],
  ]);
  assert.equal(
    caseWordDiff("облако ".repeat(600), "туча ".repeat(600))[0].length,
    1,
  );
});

test("suggestions stay local, preserve the original and allow only the offered section link", async (t) => {
  const { readProposal } = require("./server.cjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "case-comparison-"));
  const sourcePath = path.join(dir, "source.html");
  const proposalPath = path.join(dir, "proposal.json");
  const original =
    '<h2 id="case-product">Продукт</h2><p>Первый.</p><p>Второй.</p>';
  fs.writeFileSync(sourcePath, original);
  const m = model(original);
  const id = m.blocks[1].id;
  const suggestion = { id, html: 'Читай <a href="#case-product">дальше</a>.' };
  const saveProposal = (changes) =>
    fs.writeFileSync(
      proposalPath,
      JSON.stringify({ version: m.version, changes }),
    );
  assert.deepEqual(readProposal(proposalPath, m), []);
  for (const html of [
    '<a href="#case-other">Иное</a>',
    '<img src="x">',
    '<span onclick="x()">x</span>',
    "{{ x }}",
  ]) {
    saveProposal([{ id, html }]);
    assert.throws(() => readProposal(proposalPath, m));
  }
  saveProposal([suggestion, suggestion]);
  assert.throws(() => readProposal(proposalPath, m));
  saveProposal([
    suggestion,
    { id: m.blocks[2].id, html: "Изменённый второй." },
  ]);
  const proposals = readProposal(proposalPath, m);
  assert.throws(() =>
    patch(m, [{ ...suggestion, id: m.blocks[2].id }], proposals),
  );
  assert.deepEqual(readProposal(proposalPath, model(original + " ")), []);
  const server = createEditorServer({
    sourcePath,
    proposalPath,
    outputPath: path.join(dir, "out"),
    backupDir: path.join(dir, "backups"),
    build: () => {},
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  const read = async () => (await fetch(origin + "/api/case")).json();
  const data = await read();
  assert.equal(data.proposal.length, 2);
  assert.equal(fs.readFileSync(sourcePath, "utf8"), original);
  for (const url of ["/inappstory-read/", "/inappstory-speech/index.html"]) {
    const res = await fetch(origin + url, { redirect: "manual" });
    assert.equal(res.headers.get("location"), "/projects/inappstory/");
  }
  const edited = suggestion.html.replace("Читай", "Смотри");
  const result = await fetch(origin + "/api/apply", {
    method: "POST",
    headers: { Origin: origin, "X-Editor-Token": data.token },
    body: JSON.stringify({
      version: m.version,
      changes: [{ id, html: edited }],
    }),
  });
  assert.equal(result.status, 200);
  assert.equal(
    fs.readFileSync(sourcePath, "utf8"),
    original.replace("Первый.", edited),
  );
  assert.deepEqual((await read()).proposal, []);
});
