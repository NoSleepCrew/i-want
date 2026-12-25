const firebaseConfig = {
  apiKey: "AIzaSyA3KMGd68MmRETrm49KnMsGpuULkVbFdWY",
  authDomain: "herojourney-97431.firebaseapp.com",
  projectId: "herojourney-97431",
  storageBucket: "herojourney-97431.firebasestorage.app",
  messagingSenderId: "623278589011",
  appId: "1:623278589011:web:d43eb62d7b2f5c5ddb72a6",
};

const PERSONAL_CHORES = [
  "Make their beds",
  "Put dirty clothes in the hamper",
  "Put away clean clothes",
  "Keep bedrooms clean",
  "Put away toys and electronics",
  "Put shoes and backpacks away",
  "Vacuum bedrooms",
  "Change bed sheets",
  "Organize closets",
  "Organize toys and books",
  "Clean up after themselves",
];
const FAMILY_CHORES = [
  "Set the dinner table",
  "Clear the dinner table",
  "Load the dishwasher",
  "Unload the dishwasher",
  "Wipe down the kitchen table",
  "Wipe down kitchen counters",
  "Sweep the kitchen floor",
  "Feed pets",
  "Refill pet water bowls",
  "Pick up clutter in common areas",
  "Vacuum living room",
  "Mop floors",
  "Dust furniture",
  "Clean bathroom mirrors",
  "Clean bathroom sinks",
  "Wipe down bathroom counters",
  "Clean toilets with appropriate supplies",
  "Empty small trash cans",
  "Take out the trash",
  "Take out recycling",
  "Fold laundry",
  "Match socks",
  "Wipe down door handles and light switches",
  "Clean sliding glass doors",
  "Sweep the patio",
  "Sweep the front porch",
  "Water plants",
  "Pick up pet waste",
  "Bring in empty trash bins",
];
const EXTRA_CHORES = [
  "Pull weeds",
  "Rake leaves",
  "Pick up sticks and yard debris",
  "Help wash the cars",
  "Clean outdoor furniture",
];
const ALL_CHORES = PERSONAL_CHORES.concat(FAMILY_CHORES, EXTRA_CHORES);
const RESPONSIBILITY_CHORES = PERSONAL_CHORES.concat(FAMILY_CHORES);

const appEl = document.getElementById("app");
const SESSION_KEY = "iwant_user_id";

let auth;
let db;
let state = null;
let view = "home";
let banner = null;
let ready = false;

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function money(cost) {
  return cost == null ? "" : `$${Number(cost).toFixed(2)}`;
}

function nowIso() {
  return new Date().toISOString();
}

function nextId(items) {
  return items.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1;
}

function kids() {
  return state.users.filter((user) => user.role === "kid").sort((a, b) => a.id - b.id);
}

function userById(id) {
  return state.users.find((user) => user.id === Number(id));
}

function currentUser() {
  const id = Number(localStorage.getItem(SESSION_KEY) || 0);
  return userById(id) || null;
}

function balance(kidId) {
  return state.ledger
    .filter((row) => row.kid_id === kidId)
    .reduce((sum, row) => sum + Number(row.delta || 0), 0);
}

function pointsFromCost(cost) {
  if (cost == null || cost <= 0) return null;
  return Math.max(1, Math.round(cost));
}

function cleanUrl(raw) {
  const value = String(raw || "").trim();
  if (!value) return null;
  const withScheme = value.includes("://") ? value : `https://${value}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch (err) {
    return null;
  }
}

function parseCost(raw) {
  const value = String(raw || "").trim().replaceAll("$", "").replaceAll(",", "");
  if (!value) return null;
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

function parsePoints(raw) {
  const points = Number(String(raw || "").trim());
  return Number.isInteger(points) && points > 0 ? points : null;
}

function isFamily(title) {
  return FAMILY_CHORES.includes(title);
}

function isResponsibility(title) {
  return RESPONSIBILITY_CHORES.includes(title);
}

function wishStatus(wish, kidBalance) {
  if (wish.redeemed_at) return "got_it";
  if (!wish.point_value) return "waiting_points";
  if (kidBalance >= wish.point_value) return "ready";
  return "saving";
}

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function bytesToHex(buffer) {
  return Array.from(new Uint8Array(buffer))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function hashPin(pin, saltBytes) {
  const salt = saltBytes || crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(pin),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: 120000, hash: "SHA-256" },
    key,
    256
  );
  return `${bytesToHex(salt)}:${bytesToHex(bits)}`;
}

async function verifyPin(pin, stored) {
  const [saltHex, digestHex] = String(stored || "").split(":");
  if (!saltHex || !digestHex) return false;
  const hashed = await hashPin(pin, hexToBytes(saltHex));
  return hashed.split(":")[1] === digestHex;
}

function starterState() {
  const turns = {};
  const kidIds = [3, 4];
  FAMILY_CHORES.forEach((title, index) => {
    turns[title] = kidIds[index % kidIds.length];
  });
  return {
    users: [
      { id: 1, name: "Parent", role: "parent", pin_hash: "" },
      { id: 3, name: "Killian", role: "kid", pin_hash: "" },
      { id: 4, name: "Rory", role: "kid", pin_hash: "" },
    ],
    wishes: [],
    tasks: [],
    submissions: [],
    ledger: [],
    tutoring: [],
    turns,
  };
}

function stateRef() {
  return db.collection("iWant").doc("main");
}

async function saveState(mutator) {
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(stateRef());
    const current = snap.exists ? snap.data() : starterState();
    const next = mutator(structuredClone(current));
    tx.set(stateRef(), next);
  });
}

function setBanner(text, kind) {
  banner = text ? { text, kind: kind || "error" } : null;
}

function topbar(user) {
  return `
    <header class="topbar">
      <div>
        <p class="eyebrow">I Want</p>
        <h1>${escapeHtml(user.name)}</h1>
      </div>
      <div class="row">
        <button class="btn ghost small" type="button" data-view="pin">PIN</button>
        <button class="btn ghost" type="button" data-action="logout">Sign out</button>
      </div>
    </header>
  `;
}

function bannerHtml() {
  if (!banner) return "";
  return `<p class="banner ${banner.kind}">${escapeHtml(banner.text)}</p>`;
}

function renderLogin() {
  const people = state.users
    .slice()
    .sort((a, b) => (a.role === b.role ? a.name.localeCompare(b.name) : a.role === "parent" ? -1 : 1))
    .map((person, index) => `
      <label class="person ${person.role}">
        <input type="radio" name="name" value="${escapeHtml(person.name)}" ${index === 0 ? "checked" : ""} required>
        <span class="avatar">${escapeHtml(person.name[0])}</span>
        <span>
          <strong>${escapeHtml(person.name)}</strong>
          <small>${person.role === "parent" ? "Shared parent account" : "Kid"}</small>
        </span>
      </label>
    `)
    .join("");
  appEl.innerHTML = `
    <header class="hero">
      <p class="eyebrow">Family wish list</p>
      <h1>I Want</h1>
      <p class="lede">Pick your name, then enter your PIN.</p>
    </header>
    ${bannerHtml()}
    <form class="stack" data-form="login">
      <div class="people">${people}</div>
      <label class="field">
        <span>PIN</span>
        <input type="password" name="pin" inputmode="numeric" autocomplete="current-password" required>
      </label>
      <button class="btn primary" type="submit">Open my list</button>
    </form>
  `;
}

function renderPin(user) {
  appEl.innerHTML = `
    ${topbar(user)}
    <section class="section">
      <h2>Change your PIN</h2>
      ${bannerHtml()}
      <form class="stack" data-form="pin">
        <label class="field"><span>Current PIN</span><input type="password" name="current_pin" inputmode="numeric" required></label>
        <label class="field"><span>New PIN</span><input type="password" name="new_pin" inputmode="numeric" required></label>
        <label class="field"><span>Confirm new PIN</span><input type="password" name="confirm_pin" inputmode="numeric" required></label>
        <button class="btn primary" type="submit">Save PIN</button>
        <button class="btn ghost" type="button" data-view="home">Back</button>
      </form>
    </section>
  `;
}

function wishCard(wish, kid, parentView) {
  const kidBalance = balance(kid.id);
  const status = wishStatus(wish, kidBalance);
  const progress = wish.point_value ? Math.min(100, Math.round((kidBalance * 100) / wish.point_value)) : 0;
  const ready = status === "ready";
  return `
    <article class="card">
      <div class="card-head">
        <div>
          ${parentView ? `<p class="eyebrow">${escapeHtml(kid.name)}</p>` : ""}
          <h3>${escapeHtml(wish.title)}</h3>
        </div>
        ${
          status === "ready"
            ? '<span class="pill ready">Ready</span>'
            : status === "waiting_points"
              ? '<span class="pill wait">Needs cost</span>'
              : `<span class="pill">${parentView ? `${kidBalance} / ${wish.point_value}` : "Saving"}</span>`
        }
      </div>
      <p class="meta">
        ${parentView ? `For ${escapeHtml(kid.name)}` : ""}
        ${wish.cost != null ? `${parentView ? " · " : ""}${money(wish.cost)}` : ""}
        ${wish.point_value ? ` · ${wish.point_value} points` : ""}
        ${wish.url ? ` · <a href="${escapeHtml(wish.url)}" target="_blank" rel="noopener">Open link</a>` : ""}
      </p>
      ${wish.notes ? `<p class="notes">${escapeHtml(wish.notes)}</p>` : ""}
      ${
        wish.point_value
          ? `<div class="progress"><div class="bar"><span style="width:${progress}%"></span></div><p>${parentView ? `${escapeHtml(kid.name)} has ` : ""}${kidBalance} / ${wish.point_value} points</p></div>`
          : ""
      }
      ${
        parentView
          ? `<form class="stack" data-form="redeem" data-id="${wish.id}">
              <label class="spend-box">
                <input type="checkbox" name="spend" value="1" ${ready ? "required" : "disabled"}>
                <span>${
                  ready
                    ? `Spend ${wish.point_value} points on this item for ${escapeHtml(kid.name)}`
                    : `${escapeHtml(kid.name)} needs ${Math.max(0, (wish.point_value || 0) - kidBalance)} more points before this can be spent`
                }</span>
              </label>
              <button class="btn primary" type="submit" ${ready ? "" : "disabled"}>Confirm spend</button>
            </form>`
          : ""
      }
      <button class="btn ghost small" type="button" data-action="delete-wish" data-id="${wish.id}">Remove</button>
    </article>
  `;
}

function choreOptions(titles, kidId) {
  return titles
    .map((title) => {
      const task = state.tasks.find((item) => item.active && item.title === title && (item.kid_id == null || item.kid_id === kidId));
      const pending = state.submissions.some((item) => item.kid_id === kidId && item.status === "pending" && state.tasks.some((taskRow) => taskRow.id === item.task_id && taskRow.title === title));
      const points = task && task.points ? task.points : null;
      const label = `${title}${points ? ` (+${points})` : ""}${pending ? " · waiting" : ""}`;
      return `<option value="${escapeHtml(title)}" ${pending ? "disabled" : ""}>${escapeHtml(label)}</option>`;
    })
    .join("");
}

function pendingFamily(title) {
  return state.submissions.find((item) => {
    if (item.status !== "pending") return false;
    const task = state.tasks.find((taskRow) => taskRow.id === item.task_id);
    return task && task.title === title;
  });
}

function renderKid(user) {
  const kidBalance = balance(user.id);
  const wishes = state.wishes.filter((wish) => wish.kid_id === user.id && !wish.redeemed_at);
  const tutoringPending = state.tutoring
    .filter((row) => row.kid_id === user.id && row.status === "pending")
    .reduce((sum, row) => sum + Number(row.pages || 0), 0);
  const customTasks = state.tasks.filter(
    (task) => task.active && !ALL_CHORES.includes(task.title) && (task.kid_id == null || task.kid_id === user.id)
  );
  const history = state.ledger
    .filter((row) => row.kid_id === user.id)
    .slice()
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    .slice(0, 8);
  const familyRows = FAMILY_CHORES.map((title) => {
    const turnId = state.turns[title];
    const turnKid = userById(turnId);
    const pending = pendingFamily(title);
    const myTurn = turnId === user.id;
    return `
      <div class="turn-row${myTurn && !pending ? " my-turn" : ""}">
        <div>
          <strong>${escapeHtml(title)}</strong>
          <p class="meta">${
            pending
              ? `${escapeHtml(userById(pending.kid_id)?.name || "Someone")} finished this. Waiting for approval.`
              : myTurn
                ? "Your turn"
                : `${escapeHtml(turnKid?.name || "Someone")}'s turn`
          }</p>
        </div>
        ${
          pending
            ? '<span class="pill wait">Waiting</span>'
            : myTurn
              ? `<button class="btn primary small" type="button" data-action="chore" data-title="${escapeHtml(title)}">I did this</button>`
              : `<span class="pill">${escapeHtml(turnKid?.name || "")}</span>`
        }
      </div>
    `;
  }).join("");

  appEl.innerHTML = `
    ${topbar(user)}
    ${bannerHtml()}
    <section class="points-card">
      <p>Your points</p>
      <strong>${kidBalance}</strong>
      <span>Extra chores, assigned tasks, math pages, and bonus help earn points. Personal and family chores are responsibilities.</span>
    </section>
    <section class="section">
      <div class="section-head">
        <h2>Want list</h2>
        <button class="btn small" type="button" data-view="wish">Add item</button>
      </div>
      ${wishes.length ? `<div class="stack">${wishes.map((wish) => wishCard(wish, user, false)).join("")}</div>` : '<p class="empty">Nothing on your list yet. Add the first thing you want.</p>'}
    </section>
    <section class="section">
      <h2>Math tutoring</h2>
      <article class="card">
        <p class="notes">Add the pages you finished. Each page is worth 1 point after a parent approves it.</p>
        <form class="stack" data-form="tutoring">
          <label class="field"><span>Pages completed</span><input type="number" name="pages" min="1" inputmode="numeric" required></label>
          <button class="btn primary" type="submit">Add pages</button>
        </form>
        ${tutoringPending ? `<p class="meta">Waiting for a parent to approve ${tutoringPending} page${tutoringPending === 1 ? "" : "s"}.</p>` : ""}
      </article>
    </section>
    <section class="section">
      <h2>Personal responsibilities</h2>
      <article class="card">
        <p class="notes">These are yours: bedroom, clothes, and cleaning up after yourself.</p>
        <form class="stack" data-form="chore">
          <label class="field">
            <span>Personal chore</span>
            <select name="title" required><option value="">Choose a chore</option>${choreOptions(PERSONAL_CHORES, user.id)}</select>
          </label>
          <button class="btn primary" type="submit">I did this</button>
        </form>
      </article>
    </section>
    <section class="section">
      <h2>Family responsibilities</h2>
      <p class="notes">These rotate. Submit when it is your turn. The turn changes after a parent approves.</p>
      <div class="card turn-list">${familyRows}</div>
    </section>
    <section class="section">
      <h2>Extra chores</h2>
      <article class="card">
        <p class="notes">Optional jobs you can do to earn points. A parent approves them and sets the points.</p>
        <form class="stack" data-form="chore">
          <label class="field">
            <span>Extra chore</span>
            <select name="title" required><option value="">Choose a chore</option>${choreOptions(EXTRA_CHORES, user.id)}</select>
          </label>
          <button class="btn primary" type="submit">I did this</button>
        </form>
      </article>
      ${
        customTasks.length
          ? `<div class="stack">${customTasks
              .map((task) => {
                const pending = state.submissions.some((item) => item.task_id === task.id && item.kid_id === user.id && item.status === "pending");
                return `<article class="card">
                  <div class="card-head"><h3>${escapeHtml(task.title)}</h3><span class="pill points">+${task.points}</span></div>
                  ${task.details ? `<p class="notes">${escapeHtml(task.details)}</p>` : ""}
                  ${pending ? '<p class="meta">Waiting for a parent to approve.</p>' : `<button class="btn primary" type="button" data-action="task" data-id="${task.id}">I did this</button>`}
                </article>`;
              })
              .join("")}</div>`
          : ""
      }
    </section>
    ${
      history.length
        ? `<section class="section"><h2>Recent points</h2><ul class="history">${history
            .map((row) => `<li><span>${escapeHtml(row.reason)}</span><strong class="${row.delta > 0 ? "plus" : "minus"}">${row.delta > 0 ? "+" : ""}${row.delta}</strong></li>`)
            .join("")}</ul></section>`
        : ""
    }
  `;
}

function renderParent(user) {
  const pending = state.submissions
    .filter((item) => item.status === "pending")
    .map((item) => {
      const task = state.tasks.find((taskRow) => taskRow.id === item.task_id) || { title: "Task", points: 0 };
      return { ...item, title: task.title, points: task.points, kid_name: userById(item.kid_id)?.name || "Kid", needs_points: !isResponsibility(task.title) && !task.points };
    });
  const tutoringPending = state.tutoring.filter((item) => item.status === "pending");
  const openWishes = [];
  kids().forEach((kid) => {
    state.wishes
      .filter((wish) => wish.kid_id === kid.id && !wish.redeemed_at)
      .forEach((wish) => openWishes.push({ wish, kid }));
  });
  const listedTasks = state.tasks.filter((task) => task.active && (!RESPONSIBILITY_CHORES.includes(task.title) || task.points > 0));
  const familyRows = FAMILY_CHORES.map((title) => {
    const pendingItem = pendingFamily(title);
    const turnKid = userById(state.turns[title]);
    return `
      <div class="turn-row">
        <div>
          <strong>${escapeHtml(title)}</strong>
          <p class="meta">${pendingItem ? `${escapeHtml(userById(pendingItem.kid_id)?.name || "Someone")} submitted this. Approve it to pass the turn.` : `${escapeHtml(turnKid?.name || "Someone")} is up next.`}</p>
        </div>
        ${pendingItem ? '<span class="pill wait">Waiting</span>' : `<span class="pill ready">${escapeHtml(turnKid?.name || "")}</span>`}
      </div>
    `;
  }).join("");

  appEl.innerHTML = `
    ${topbar(user)}
    ${bannerHtml()}
    <section class="points-card">
      <p>Parent tools</p>
      <strong>Confirm and spend points</strong>
      <span>Approve earned points here, then spend them on a child's item when they have enough.</span>
    </section>
    <section class="section">
      <h2>Bonus points</h2>
      <article class="card">
        <p class="notes">Use this when a kid helps without being asked.</p>
        <form class="stack" data-form="bonus">
          <label class="field"><span>Who earned it?</span><select name="kid_id">${kids().map((kid) => `<option value="${kid.id}">${escapeHtml(kid.name)}</option>`).join("")}</select></label>
          <label class="field"><span>Bonus points</span><input type="number" name="points" min="1" required></label>
          <label class="field"><span>What did they do?</span><input type="text" name="reason" maxlength="80" placeholder="Cleared the table without being asked"></label>
          <button class="btn primary" type="submit">Give bonus points</button>
        </form>
      </article>
    </section>
    <section class="section">
      <div class="section-head"><h2>Waiting for you</h2><span class="count">${pending.length + tutoringPending.length}</span></div>
      ${
        pending.length || tutoringPending.length
          ? `<div class="stack">
              ${pending
                .map(
                  (item) => `<article class="card">
                    <div class="card-head">
                      <h3>${escapeHtml(item.kid_name)} finished ${escapeHtml(item.title)}</h3>
                      ${item.points ? `<span class="pill points">+${item.points}</span>` : item.needs_points ? '<span class="pill wait">Needs points</span>' : '<span class="pill">Responsibility</span>'}
                    </div>
                    <div class="row">
                      <form class="inline" data-form="approve" data-id="${item.id}">
                        ${item.needs_points ? '<input type="number" name="points" min="1" placeholder="Points" required>' : ""}
                        <button class="btn primary" type="submit">Approve</button>
                      </form>
                      <button class="btn ghost" type="button" data-action="reject" data-id="${item.id}">Not yet</button>
                    </div>
                  </article>`
                )
                .join("")}
              ${tutoringPending
                .map(
                  (item) => `<article class="card">
                    <div class="card-head">
                      <h3>${escapeHtml(userById(item.kid_id)?.name || "Kid")} finished ${item.pages} math page${item.pages === 1 ? "" : "s"}</h3>
                      <span class="pill points">+${item.pages}</span>
                    </div>
                    <div class="row">
                      <button class="btn primary" type="button" data-action="approve-tutor" data-id="${item.id}">Approve</button>
                      <button class="btn ghost" type="button" data-action="reject-tutor" data-id="${item.id}">Not yet</button>
                    </div>
                  </article>`
                )
                .join("")}
            </div>`
          : '<p class="empty">Nothing waiting. The lists are up to date.</p>'
      }
    </section>
    <section class="section">
      <div class="section-head">
        <h2>Want lists</h2>
        <button class="btn primary small" type="button" data-view="wish">Add wish</button>
      </div>
      <div class="balance-row">${kids().map((kid) => `<span class="pill points">${escapeHtml(kid.name)} · ${balance(kid.id)} pts</span>`).join("")}</div>
      ${openWishes.length ? `<div class="stack">${openWishes.map(({ wish, kid }) => wishCard(wish, kid, true)).join("")}</div>` : '<p class="empty">No wishes yet. Add one with a dollar cost.</p>'}
    </section>
    <section class="section">
      <h2>Family turns</h2>
      <p class="notes">Each rotating chore shows whose turn it is. The turn changes after you approve the finished chore.</p>
      <div class="card turn-list">${familyRows}</div>
    </section>
    <section class="section">
      <div class="section-head">
        <h2>Tasks</h2>
        <button class="btn primary small" type="button" data-view="task">Add task</button>
      </div>
      ${
        listedTasks.length
          ? `<div class="stack">${listedTasks
              .map(
                (task) => `<article class="card">
                  <div class="card-head"><h3>${escapeHtml(task.title)}</h3>${task.points ? `<span class="pill points">+${task.points}</span>` : '<span class="pill wait">Needs points</span>'}</div>
                  <p class="meta">${escapeHtml(userById(task.kid_id)?.name || "Both kids")}</p>
                  ${task.details ? `<p class="notes">${escapeHtml(task.details)}</p>` : ""}
                  <form class="inline" data-form="task-points" data-id="${task.id}">
                    <input type="number" name="points" min="1" value="${task.points || ""}" required>
                    <button class="btn primary" type="submit">Save points</button>
                  </form>
                  <button class="btn ghost small" type="button" data-action="archive" data-id="${task.id}">Archive</button>
                </article>`
              )
              .join("")}</div>`
          : '<p class="empty">Add an extra chore or custom task, then set how many points it is worth.</p>'
      }
    </section>
  `;
}

function renderWish(user) {
  appEl.innerHTML = `
    ${topbar(user)}
    <section class="section">
      <h2>Add something you want</h2>
      ${bannerHtml()}
      <form class="stack" data-form="wish">
        ${
          user.role === "parent"
            ? `<label class="field"><span>Who is this for?</span><select name="kid_id">${kids().map((kid) => `<option value="${kid.id}">${escapeHtml(kid.name)}</option>`).join("")}</select></label>`
            : ""
        }
        <label class="field"><span>Item</span><input type="text" name="title" maxlength="80" required></label>
        <label class="field"><span>Link</span><input type="text" name="url" inputmode="url" placeholder="https://"></label>
        <label class="field"><span>Cost</span><input type="text" name="cost" inputmode="decimal" required></label>
        <p class="meta">Points match the dollar cost. A $25 item is worth 25 points.</p>
        <label class="field"><span>Notes</span><textarea name="notes" rows="3"></textarea></label>
        <button class="btn primary" type="submit">Save to the list</button>
        <button class="btn ghost" type="button" data-view="home">Cancel</button>
      </form>
    </section>
  `;
}

function renderTask(user) {
  const groups = [
    ["Personal responsibilities", PERSONAL_CHORES],
    ["Family responsibilities", FAMILY_CHORES],
    ["Extra chores", EXTRA_CHORES],
  ]
    .map(
      ([name, titles]) =>
        `<p class="picker-group">${name}</p>${titles.map((title) => `<button type="button" class="picker-option" data-value="${escapeHtml(title)}">${escapeHtml(title)}</button>`).join("")}`
    )
    .join("");
  appEl.innerHTML = `
    ${topbar(user)}
    <section class="section">
      <h2>Add a task</h2>
      ${bannerHtml()}
      <form class="stack" data-form="task" id="task-form">
        <div class="field">
          <span>Task</span>
          <input type="search" id="task-search" placeholder="Search chores" autocomplete="off">
          <input type="hidden" name="task_choice" id="task-choice">
          <div class="task-picker" id="task-picker">
            ${groups}
            <button type="button" class="picker-option other" data-value="__other__">Other</button>
          </div>
          <p class="meta" id="task-picked">Pick a chore, or choose Other to add a new task.</p>
        </div>
        <label class="field" id="other-task" hidden>
          <span>New task</span>
          <input type="text" name="custom_title" maxlength="80">
        </label>
        <label class="field"><span>Details</span><textarea name="details" rows="3"></textarea></label>
        <label class="field"><span>Point value</span><input type="number" name="points" min="1" required></label>
        <label class="field">
          <span>Who can do it?</span>
          <select name="kid_id">
            <option value="">Both kids</option>
            ${kids().map((kid) => `<option value="${kid.id}">${escapeHtml(kid.name)} only</option>`).join("")}
          </select>
        </label>
        <button class="btn primary" type="submit">Save task</button>
        <button class="btn ghost" type="button" data-view="home">Cancel</button>
      </form>
    </section>
  `;
  bindTaskPicker();
}

function bindTaskPicker() {
  const search = document.getElementById("task-search");
  const picker = document.getElementById("task-picker");
  const choice = document.getElementById("task-choice");
  const picked = document.getElementById("task-picked");
  const otherWrap = document.getElementById("other-task");
  if (!picker) return;
  function setChoice(value) {
    choice.value = value;
    picker.querySelectorAll(".picker-option").forEach((button) => {
      button.classList.toggle("selected", button.dataset.value === value);
    });
    const isOther = value === "__other__";
    otherWrap.hidden = !isOther;
    picked.textContent = isOther ? "Selected: Other" : value ? `Selected: ${value}` : "Pick a chore, or choose Other to add a new task.";
  }
  picker.addEventListener("click", (event) => {
    const button = event.target.closest(".picker-option");
    if (button) setChoice(button.dataset.value);
  });
  search.addEventListener("input", () => {
    const query = search.value.trim().toLowerCase();
    picker.querySelectorAll(".picker-option").forEach((button) => {
      if (button.dataset.value === "__other__") return;
      button.hidden = Boolean(query) && !button.dataset.value.toLowerCase().includes(query);
    });
  });
}

function render() {
  if (!ready || !state) {
    appEl.innerHTML = `<p class="empty">Opening the family list...</p>`;
    return;
  }
  const user = currentUser();
  if (!user) {
    renderLogin();
    return;
  }
  if (view === "pin") renderPin(user);
  else if (view === "wish") renderWish(user);
  else if (view === "task" && user.role === "parent") renderTask(user);
  else if (user.role === "parent") renderParent(user);
  else renderKid(user);
}

function findOrCreateTask(draft, title, kidId) {
  let task = draft.tasks.find((item) => item.active && item.title === title && (item.kid_id == null || item.kid_id === kidId));
  if (task) return task;
  task = {
    id: nextId(draft.tasks),
    title,
    details: null,
    points: 0,
    kid_id: null,
    active: true,
    created_at: nowIso(),
  };
  draft.tasks.push(task);
  return task;
}

async function submitChore(title) {
  const user = currentUser();
  if (!user || user.role !== "kid" || !ALL_CHORES.includes(title)) return;
  await saveState((draft) => {
    if (isFamily(title)) {
      if (draft.turns[title] !== user.id) return draft;
      const already = draft.submissions.some((item) => {
        const task = draft.tasks.find((taskRow) => taskRow.id === item.task_id);
        return item.status === "pending" && task && task.title === title;
      });
      if (already) return draft;
    }
    const task = findOrCreateTask(draft, title, user.id);
    const pending = draft.submissions.some((item) => item.task_id === task.id && item.kid_id === user.id && item.status === "pending");
    if (!pending) {
      draft.submissions.push({
        id: nextId(draft.submissions),
        task_id: task.id,
        kid_id: user.id,
        status: "pending",
        submitted_at: nowIso(),
      });
    }
    return draft;
  });
}

appEl.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-view], [data-action]");
  if (!button) return;
  if (button.dataset.view) {
    view = button.dataset.view;
    setBanner("");
    render();
    return;
  }
  const action = button.dataset.action;
  try {
    if (action === "logout") {
      localStorage.removeItem(SESSION_KEY);
      view = "home";
      render();
    } else if (action === "delete-wish") {
      const user = currentUser();
      const wishId = Number(button.dataset.id);
      await saveState((draft) => {
        draft.wishes = draft.wishes.filter((wish) => !(wish.id === wishId && (user.role === "parent" || wish.kid_id === user.id)));
        return draft;
      });
    } else if (action === "chore") {
      await submitChore(button.dataset.title);
    } else if (action === "task") {
      const user = currentUser();
      const taskId = Number(button.dataset.id);
      await saveState((draft) => {
        const task = draft.tasks.find((item) => item.id === taskId && item.active);
        if (!task || (task.kid_id != null && task.kid_id !== user.id)) return draft;
        const pending = draft.submissions.some((item) => item.task_id === taskId && item.kid_id === user.id && item.status === "pending");
        if (!pending) {
          draft.submissions.push({ id: nextId(draft.submissions), task_id: taskId, kid_id: user.id, status: "pending", submitted_at: nowIso() });
        }
        return draft;
      });
    } else if (action === "reject" || action === "reject-tutor") {
      const id = Number(button.dataset.id);
      await saveState((draft) => {
        const list = action === "reject" ? draft.submissions : draft.tutoring;
        const row = list.find((item) => item.id === id && item.status === "pending");
        if (row) row.status = "rejected";
        return draft;
      });
    } else if (action === "approve-tutor") {
      const id = Number(button.dataset.id);
      await saveState((draft) => {
        const row = draft.tutoring.find((item) => item.id === id && item.status === "pending");
        if (!row) return draft;
        row.status = "approved";
        draft.ledger.push({
          id: nextId(draft.ledger),
          kid_id: row.kid_id,
          delta: row.pages,
          reason: `Math tutoring: ${row.pages} ${row.pages === 1 ? "page" : "pages"}`,
          created_at: nowIso(),
        });
        return draft;
      });
    } else if (action === "archive") {
      const id = Number(button.dataset.id);
      await saveState((draft) => {
        const task = draft.tasks.find((item) => item.id === id);
        if (task) task.active = false;
        return draft;
      });
    }
  } catch (err) {
    setBanner("That change could not be saved. Try again.");
    render();
  }
});

appEl.addEventListener("submit", async (event) => {
  const form = event.target.closest("form");
  if (!form) return;
  event.preventDefault();
  const data = new FormData(form);
  const user = currentUser();
  try {
    if (form.dataset.form === "login") {
      const person = state.users.find((item) => item.name === data.get("name"));
      if (!person || !(await verifyPin(String(data.get("pin") || "").trim(), person.pin_hash))) {
        setBanner("That PIN did not match. Try again.");
        render();
        return;
      }
      localStorage.setItem(SESSION_KEY, String(person.id));
      view = "home";
      setBanner("");
      render();
      return;
    }
    if (form.dataset.form === "pin") {
      const currentPin = String(data.get("current_pin") || "").trim();
      const newPin = String(data.get("new_pin") || "").trim();
      if (!(await verifyPin(currentPin, user.pin_hash))) {
        setBanner("The current PIN did not match.");
      } else if (newPin.length < 4) {
        setBanner("Use at least 4 digits.");
      } else if (newPin !== String(data.get("confirm_pin") || "").trim()) {
        setBanner("The new PINs did not match.");
      } else {
        const pinHash = await hashPin(newPin);
        await saveState((draft) => {
          const person = draft.users.find((item) => item.id === user.id);
          if (person) person.pin_hash = pinHash;
          return draft;
        });
        setBanner("Your PIN is updated.", "ok");
      }
      render();
      return;
    }
    if (form.dataset.form === "wish") {
      const title = String(data.get("title") || "").trim();
      const cost = parseCost(data.get("cost"));
      const url = cleanUrl(data.get("url"));
      const ownerId = user.role === "kid" ? user.id : Number(data.get("kid_id"));
      if (!title) setBanner("Add a name for the item.");
      else if (String(data.get("url") || "").trim() && !url) setBanner("That link does not look valid.");
      else if (!cost) setBanner("Add the dollar cost so the point value can be set.");
      else {
        await saveState((draft) => {
          draft.wishes.push({
            id: nextId(draft.wishes),
            kid_id: ownerId,
            title,
            url,
            cost,
            notes: String(data.get("notes") || "").trim() || null,
            point_value: pointsFromCost(cost),
            redeemed_at: null,
            created_at: nowIso(),
          });
          return draft;
        });
        view = "home";
        setBanner("");
      }
      render();
      return;
    }
    if (form.dataset.form === "chore") {
      await submitChore(String(data.get("title") || ""));
      return;
    }
    if (form.dataset.form === "tutoring") {
      const pages = parsePoints(data.get("pages"));
      if (pages) {
        await saveState((draft) => {
          draft.tutoring.push({ id: nextId(draft.tutoring), kid_id: user.id, pages, status: "pending", submitted_at: nowIso() });
          return draft;
        });
      }
      return;
    }
    if (form.dataset.form === "bonus") {
      const kidId = Number(data.get("kid_id"));
      const points = parsePoints(data.get("points"));
      const note = String(data.get("reason") || "").trim() || "Did something without being asked";
      if (points) {
        await saveState((draft) => {
          draft.ledger.push({ id: nextId(draft.ledger), kid_id: kidId, delta: points, reason: `Bonus: ${note}`, created_at: nowIso() });
          return draft;
        });
      }
      return;
    }
    if (form.dataset.form === "approve") {
      const id = Number(form.dataset.id);
      const entered = parsePoints(data.get("points"));
      await saveState((draft) => {
        const row = draft.submissions.find((item) => item.id === id && item.status === "pending");
        if (!row) return draft;
        const task = draft.tasks.find((item) => item.id === row.task_id);
        if (!task) return draft;
        let points = Number(task.points || 0);
        if (points <= 0 && !isResponsibility(task.title)) {
          if (!entered) return draft;
          points = entered;
          task.points = entered;
        }
        row.status = "approved";
        if (points > 0) {
          draft.ledger.push({ id: nextId(draft.ledger), kid_id: row.kid_id, delta: points, reason: `Task: ${task.title}`, created_at: nowIso() });
        }
        if (isFamily(task.title)) {
          const kidIds = draft.users.filter((item) => item.role === "kid").map((item) => item.id).sort((a, b) => a - b);
          const index = kidIds.indexOf(row.kid_id);
          draft.turns[task.title] = kidIds[(index + 1) % kidIds.length];
        }
        return draft;
      });
      return;
    }
    if (form.dataset.form === "redeem") {
      if (data.get("spend") !== "1") return;
      const id = Number(form.dataset.id);
      await saveState((draft) => {
        const wish = draft.wishes.find((item) => item.id === id && !item.redeemed_at);
        if (!wish || !wish.point_value) return draft;
        const kidBalance = draft.ledger.filter((row) => row.kid_id === wish.kid_id).reduce((sum, row) => sum + Number(row.delta || 0), 0);
        if (kidBalance < wish.point_value) return draft;
        wish.redeemed_at = nowIso();
        draft.ledger.push({ id: nextId(draft.ledger), kid_id: wish.kid_id, delta: -wish.point_value, reason: `Got: ${wish.title}`, created_at: nowIso() });
        return draft;
      });
      return;
    }
    if (form.dataset.form === "task") {
      const choice = String(data.get("task_choice") || "");
      const title = choice === "__other__" ? String(data.get("custom_title") || "").trim() : choice;
      const points = parsePoints(data.get("points"));
      if (!title || !points) {
        setBanner("Pick a task or add a new one, and set a point value.");
        render();
        return;
      }
      await saveState((draft) => {
        draft.tasks.push({
          id: nextId(draft.tasks),
          title,
          details: String(data.get("details") || "").trim() || null,
          points,
          kid_id: data.get("kid_id") ? Number(data.get("kid_id")) : null,
          active: true,
          created_at: nowIso(),
        });
        return draft;
      });
      view = "home";
      setBanner("");
      render();
      return;
    }
    if (form.dataset.form === "task-points") {
      const points = parsePoints(data.get("points"));
      const id = Number(form.dataset.id);
      if (points) {
        await saveState((draft) => {
          const task = draft.tasks.find((item) => item.id === id);
          if (task) task.points = points;
          return draft;
        });
      }
    }
  } catch (err) {
    setBanner("That change could not be saved. Try again.");
    render();
  }
});

async function start() {
  try {
    firebase.initializeApp(firebaseConfig);
    auth = firebase.auth();
    db = firebase.firestore();
    await auth.signInAnonymously();
    stateRef().onSnapshot(
      (snap) => {
        state = snap.exists ? snap.data() : starterState();
        ready = true;
        render();
      },
      () => {
        appEl.innerHTML = `<p class="banner error">The family list could not connect. Refresh and try again.</p>`;
      }
    );
  } catch (err) {
    appEl.innerHTML = `<p class="banner error">The family list could not connect. Refresh and try again.</p>`;
  }
}

start();
