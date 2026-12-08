// Client-side session helpers for Startup Sandbox demo auth.
(function () {
  const USERS_KEY = "sandbox.users.v1";
  const SESSION_KEY = "sandbox.session.v1";
  const APP_PAGES = new Set([
    "/index.html",
    "/Simulation.html",
    "/Learning.html",
    "index.html",
    "Simulation.html",
    "Learning.html",
  ]);

  function loadUsers() {
    try {
      return JSON.parse(localStorage.getItem(USERS_KEY) || "{}");
    } catch {
      return {};
    }
  }

  function saveUsers(users) {
    localStorage.setItem(USERS_KEY, JSON.stringify(users));
  }

  function getSession() {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const session = JSON.parse(raw);
      if (!session?.email) return null;
      return session;
    } catch {
      return null;
    }
  }

  function setSession(session) {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  }

  function clearSession() {
    localStorage.removeItem(SESSION_KEY);
  }

  function normalizeEmail(email) {
    return String(email || "").trim().toLowerCase();
  }

  function register(email, password, name) {
    const key = normalizeEmail(email);
    if (!key || !key.includes("@")) throw new Error("Enter a valid email.");
    if (!password || String(password).length < 6) throw new Error("Password must be at least 6 characters.");
    const users = loadUsers();
    if (users[key]) throw new Error("That email already has an account. Sign in instead.");
    users[key] = {
      email: key,
      name: String(name || "").trim() || key.split("@")[0],
      // Demo-only local hash stand-in (not production security).
      password: String(password),
      createdAt: new Date().toISOString(),
    };
    saveUsers(users);
    const session = { email: key, name: users[key].name, at: new Date().toISOString() };
    setSession(session);
    return session;
  }

  function login(email, password) {
    const key = normalizeEmail(email);
    if (!key || !password) throw new Error("Email and password are required.");
    const users = loadUsers();
    const user = users[key];
    if (!user || user.password !== String(password)) {
      throw new Error("Wrong email or password.");
    }
    const session = { email: key, name: user.name, at: new Date().toISOString() };
    setSession(session);
    return session;
  }

  function logout() {
    clearSession();
    window.location.href = "landing.html";
  }

  function requireAuth() {
    const path = window.location.pathname.split("/").pop() || "index.html";
    const isApp = APP_PAGES.has(path) || APP_PAGES.has(window.location.pathname);
    if (!isApp) return getSession();
    const session = getSession();
    if (!session) {
      const next = encodeURIComponent(path === "/" ? "index.html" : path);
      window.location.replace(`login.html?next=${next}`);
      return null;
    }
    return session;
  }

  function paintNavUser(session) {
    if (!session) return;
    const slot = document.getElementById("navUserSlot");
    if (!slot) return;
    slot.innerHTML = `
      <span class="nav-user" title="${session.email}">${session.name || session.email}</span>
      <button type="button" class="nav-logout" id="navLogout">Log out</button>
    `;
    document.getElementById("navLogout")?.addEventListener("click", logout);
  }

  window.SandboxAuth = {
    getSession,
    register,
    login,
    logout,
    requireAuth,
    paintNavUser,
  };

  // Gate protected app pages as early as possible (landing/login and "/" stay open).
  const rawFile = window.location.pathname.split("/").pop() || "";
  const file = rawFile.toLowerCase();
  if (["index.html", "simulation.html", "learning.html"].includes(file)) {
    const session = requireAuth();
    if (session) {
      document.addEventListener("DOMContentLoaded", () => paintNavUser(session));
      if (document.readyState !== "loading") paintNavUser(session);
    }
  }
})();
