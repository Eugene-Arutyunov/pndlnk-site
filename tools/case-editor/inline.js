(async () => {
  const status = document.querySelector("#case-editor-status");
  const saveButton = document.querySelector("#case-editor-save");
  const compare = document.querySelector("#case-compare");
  const mode = document.querySelector("#case-editor-mode");
  const changes = document.querySelector("#case-changes");
  const reading = document.querySelector("#case-reading");
  const article = document.querySelector(".case-inappstory");
  const say = (message) => {
    status.textContent = message;
  };
  const make = (tag, cls, text = "") => {
    const node = document.createElement(tag);
    node.className = cls;
    node.textContent = text;
    return node;
  };
  const response = await fetch("/api/case", { cache: "no-store" });
  if (!response.ok) throw Error("Не удалось загрузить редактор. Обнови страницу.");
  const data = await response.json();
  if (document.querySelector('meta[name="case-editor-version"]')?.content !== data.version)
    throw Error("Страница устарела. Обнови её перед редактированием.");

  const draftKey = `inappstory-inline:${data.version}`;
  const blocks = new Map(data.blocks.map((b) => [b.id, b]));
  const groups = new Map(),
    originals = new Map(),
    proposals = new Map();
  const dirty = new Map(),
    overrides = new Map(),
    undone = new Map();
  let saving = false,
    storageOK = true,
    lastEdit,
    articleY = 0;
  let view = "layout";
  for (const node of article.querySelectorAll("[data-case-edit]")) {
    const id = node.dataset.caseEdit;
    if (!blocks.has(id)) continue;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(node);
    originals.set(id, node.innerHTML);
  }
  const current = (id) => dirty.get(id) ?? originals.get(id);
  const asChanges = (map) => [...map].map(([id, html]) => ({ id, html }));
  const editable = () => !saving && (view === "layout" || view === "compare");
  function paint(id, except) {
    for (const node of groups.get(id)) {
      const html = view === "source" ? originals.get(id) : current(id);
      if (node !== except && node.innerHTML !== html) node.innerHTML = html;
      node.toggleAttribute("data-case-changed", view === "layout" && dirty.has(id));
    }
  }
  function update() {
    mode.disabled = saving;
    compare.disabled = saving || (!dirty.size && !undone.size && view !== "compare");
    compare.textContent = view === "compare" ? "К тексту" : "Сравнить";
    compare.setAttribute("aria-pressed", String(view === "compare"));
    saveButton.disabled = saving || !dirty.size || view === "source";
    const n = dirty.size;
    const unit =
      n % 100 >= 11 && n % 100 <= 14
        ? "правок"
        : n % 10 === 1
          ? "правку"
          : [2, 3, 4].includes(n % 10)
            ? "правки"
            : "правок";
    saveButton.textContent = n ? `Сохранить ${n} ${unit}` : "Сохранить";
    if (saving) say("Сохраняю…");
    else if (!storageOK) say("Черновик доступен только в этой вкладке");
    else if (view === "source") say("Только чтение");
    else if (!n && view === "layout") say("Кликни по тексту, чтобы исправить");
    else say("");
  }

  // Держим пользовательские правки отдельно от предложений. Возврат
  // к исходному абзацу тоже запоминается и переживает обновление страницы.
  function store() {
    try {
      if (overrides.size)
        localStorage.setItem(
          draftKey,
          JSON.stringify({
            version: data.version,
            changes: asChanges(overrides),
          })
        );
      else localStorage.removeItem(draftKey);
      storageOK = true;
    } catch {
      storageOK = false;
    }
  }
  function change(id, html, except) {
    lastEdit = id;
    if (html === originals.get(id)) dirty.delete(id);
    else dirty.set(id, html);
    if (html === (proposals.get(id) ?? originals.get(id))) overrides.delete(id);
    else overrides.set(id, html);
    if (dirty.has(id)) undone.delete(id);
    paint(id, except);
    store();
    update();
  }

  for (const { id, html } of data.proposal || []) {
    if (!groups.has(id)) continue;
    const template = document.createElement("template");
    template.innerHTML = html;
    const normalized = template.innerHTML;
    if (normalized === originals.get(id)) continue;
    proposals.set(id, normalized);
    dirty.set(id, normalized);
  }
  try {
    const draft = JSON.parse(localStorage.getItem(draftKey) || "null");
    if (draft?.version === data.version && Array.isArray(draft.changes)) {
      for (const { id, html } of draft.changes) {
        if (!groups.has(id) || typeof html !== "string") continue;
        overrides.set(id, html);
        if (html === originals.get(id)) {
          dirty.delete(id);
          if (proposals.has(id)) undone.set(id, proposals.get(id));
        } else dirty.set(id, html);
      }
    }
  } catch {
    storageOK = false;
  }

  function bind(node, id, afterInput) {
    node.contentEditable = "true";
    node.spellcheck = true;
    node.addEventListener("input", () => {
      if (!editable()) return;
      change(id, node.innerHTML, node);
      afterInput?.();
    });
    node.addEventListener("paste", (e) => {
      if (!node.isContentEditable) return;
      e.preventDefault();
      document.execCommand("insertText", false, e.clipboardData.getData("text/plain"));
    });
    node.addEventListener("drop", (e) => e.preventDefault());
    node.addEventListener("beforeinput", (e) => {
      if (
        e.inputType?.startsWith("format") ||
        ["insertOrderedList", "insertUnorderedList"].includes(e.inputType)
      )
        e.preventDefault();
    });
    node.addEventListener("keydown", (e) => {
      if (node.isContentEditable && e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        document.execCommand("insertLineBreak");
      }
    });
    node.addEventListener("click", (e) => {
      if (!node.isContentEditable) return;
      e.stopPropagation();
      if (e.target.closest("a")) e.preventDefault();
    });
  }
  for (const [id, nodes] of groups) {
    for (const node of nodes) bind(node, id);
    if (dirty.has(id) || overrides.has(id)) paint(id);
  }

  // Подсветка через Range оставляет курсор и разметку редактируемого
  // абзаца нетронутыми. В исходник попадёт только введённый текст.
  const highlights =
    window.CSS?.highlights && window.Highlight ? [new Highlight(), new Highlight()] : null;
  if (highlights) {
    CSS.highlights.set("case-removed", highlights[0]);
    CSS.highlights.set("case-added", highlights[1]);
  }
  function wordRanges(node, spans) {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const ranges = [];
    let offset = 0,
      i = 0;
    while (i < spans.length && walker.nextNode()) {
      const text = walker.currentNode;
      const end = offset + text.length;
      while (i < spans.length && spans[i][0] < end) {
        const [from, to] = spans[i];
        const range = new Range();
        range.setStart(text, Math.max(0, from - offset));
        range.setEnd(text, Math.min(text.length, to - offset));
        ranges.push(range);
        if (to > end) break;
        i++;
      }
      offset = end;
    }
    return ranges;
  }
  function comparisonRow(id) {
    const row = make("div", "case-change");
    const before = make("div", "case-change-before");
    const after = make("div", "case-change-after");
    before.innerHTML = originals.get(id);
    before.addEventListener("click", (e) => e.preventDefault());
    after.innerHTML = current(id);
    after.setAttribute("role", "textbox");
    after.setAttribute("aria-multiline", "true");
    after.setAttribute("aria-label", `Вариант — ${blocks.get(id).section}`);
    const actions = make("div", "case-change-actions");
    const locate = make("button", "", "В тексте");
    const undo = make("button", "");
    actions.append(locate, undo);
    row.append(before, after, actions);
    let ranges = [[], []];
    function refresh() {
      undo.textContent = undone.has(id) ? "Повторить правку" : "Вернуть исходный текст";
      undo.disabled = !dirty.has(id) && !undone.has(id);
      row.classList.toggle("unchanged", !dirty.has(id));
      if (!highlights) return;
      const diff = caseWordDiff(before.textContent, after.textContent);
      for (const [i, node] of [before, after].entries()) {
        for (const r of ranges[i]) highlights[i].delete(r);
        ranges[i] = wordRanges(node, diff[i]);
        for (const r of ranges[i]) highlights[i].add(r);
      }
    }
    bind(after, id, refresh);
    locate.onclick = () => show("layout", id);
    undo.onclick = () => {
      if (undone.has(id)) change(id, undone.get(id));
      else {
        undone.set(id, current(id));
        change(id, originals.get(id));
      }
      after.innerHTML = current(id);
      refresh();
    };
    refresh();
    return row;
  }

  function buildComparison() {
    const heading = make("div", "case-changes-title", "InAppStory");
    const labels = make("div", "case-changes-labels");
    labels.append(
      make("span", "", "Сохранено в кейсе"),
      make("span", "", "Вариант · можно редактировать")
    );
    changes.replaceChildren(heading, labels);
    let section;
    for (const [id, block] of blocks) {
      if (!dirty.has(id) && !undone.has(id)) continue;
      if (section !== block.section) {
        section = block.section;
        changes.append(make("h2", "", section));
      }
      changes.append(comparisonRow(id));
    }
  }
  function plainText() {
    const nodes = article.querySelectorAll(
      "h1,h2,h3,.case-summary p,.case-summary li,.case-people li,.ids__text-width p,.ids__text-width li,.ksc-program-row__summary,.case-narrative-table__text p,.review-name,.review-text p,.case-ksc-cta"
    );
    reading.textContent = [...nodes]
      .filter(
        (n) =>
          !n.closest(
            ".case-field-promo,.dkcp-scheme,.sidenote,.case-summary__format-more,.caption"
          ) && !n.parentElement.closest("li")
      )
      .map((n) => n.textContent.replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .join("\n\n");
  }
  function reveal(id) {
    const target = groups.get(id)?.find((n) => n.getClientRects().length);
    if (!target) return;
    target.scrollIntoView({ block: "center", behavior: "instant" });
    target.focus({ preventScroll: true });
  }
  function show(next, id) {
    if (saving) return;
    if (view === "layout" || view === "source" || view === "scan") articleY = window.scrollY;
    if (view === "compare") {
      highlights?.forEach((h) => h.clear());
      changes.replaceChildren();
    }
    if (view === "plain") reading.replaceChildren();
    view = next;
    document.body.dataset.caseView = view;
    changes.hidden = view !== "compare";
    reading.hidden = view !== "plain";
    mode.value = view === "compare" ? "layout" : view;
    for (const [key, nodes] of groups) {
      for (const node of nodes) node.contentEditable = String(view === "layout");
      if (dirty.has(key)) paint(key);
    }
    if (view === "compare") {
      buildComparison();
      changes.scrollTop = 0;
    }
    if (view === "plain") plainText();
    update();
    window.scrollTo({
      top: view === "compare" || view === "plain" ? 0 : articleY,
      behavior: "instant",
    });
    if (id) reveal(id);
  }
  mode.onchange = () => show(mode.value);
  compare.onclick = () => show(view === "compare" ? "layout" : "compare");

  async function save() {
    if (saving || !dirty.size || view === "source") return;
    saving = true;
    update();
    article.inert = changes.inert = true;
    try {
      const result = await fetch("/api/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Editor-Token": data.token },
        body: JSON.stringify({ version: data.version, changes: asChanges(dirty) }),
      });
      const body = await result.json();
      if (!result.ok)
        throw Error(body.error || "Не удалось сохранить. Правки остались в браузере.");
      const savedId = dirty.has(lastEdit) ? lastEdit : dirty.keys().next().value;
      const index = data.blocks.findIndex((b) => b.id === savedId);
      dirty.clear();
      overrides.clear();
      try {
        localStorage.removeItem(draftKey);
        sessionStorage.setItem(
          "inappstory-inline-saved",
          JSON.stringify({
            y: view === "layout" ? window.scrollY : articleY,
            index: view === "compare" ? index : -1,
          })
        );
      } catch {
        /* Без хранилища откроется сохранённый исходник. */
      }
      window.location.reload();
    } catch (error) {
      saving = false;
      article.inert = changes.inert = false;
      update();
      say(error.message);
    }
  }
  saveButton.onclick = save;
  document.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.code === "KeyS") {
      event.preventDefault();
      save();
    }
  });
  window.addEventListener("beforeunload", (event) => {
    if (!overrides.size || storageOK) return;
    event.preventDefault();
    event.returnValue = "";
  });
  update();
  const scheme = article.querySelector(".dkcp-scheme--first");
  if (scheme && location.hash === "#proof-first-model") {
    scheme.id = "proof-first-model";
    scheme.scrollIntoView({ behavior: "instant" });
  }
  try {
    const saved = JSON.parse(sessionStorage.getItem("inappstory-inline-saved") || "null");
    if (saved) {
      sessionStorage.removeItem("inappstory-inline-saved");
      window.scrollTo({ top: saved.y || 0, behavior: "instant" });
      if (saved.index >= 0) reveal(data.blocks[saved.index]?.id);
      say("Сохранено");
    }
  } catch {
    /* Позицию страницы можно не восстанавливать. */
  }
})().catch((error) => {
  const status = document.querySelector("#case-editor-status");
  if (status) status.textContent = error.message;
});
