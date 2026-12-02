// Isometric "startup campus" rendered on <canvas>. Each operating-budget
// department is a building on a platform, fed by pipes from a central cash core.
(() => {
  const TEAL = "#2ee6b6";
  const TEAL_RGB = "46,230,182";
  const EVENT_COLORS = { funding: "250,204,21", crisis: "248,113,113", growth: "52,211,153", milestone: "167,139,250" };

  const DEPTS = [
    { key: "rnd", name: "R&D", style: "lab", desc: "Product quality, tech debt" },
    { key: "marketing", name: "Marketing", style: "tower", desc: "User growth, awareness" },
    { key: "cloud", name: "Cloud", style: "datacenter", desc: "Reliability, scale" },
    { key: "compliance", name: "Compliance", style: "vault", desc: "Regulatory risk, trust" },
    { key: "clinical_ops", name: "Operations", style: "warehouse", desc: "Delivery, retention" },
    { key: "hiring", name: "Hiring", style: "offices", desc: "Team capacity, morale" },
    { key: "founder_salary", name: "Founder Salary", style: "hq", desc: "Founder stress, focus" },
  ];
  const RING = 5.4;
  DEPTS.forEach((dept, i) => {
    const angle = (i / DEPTS.length) * Math.PI * 2 - Math.PI * 0.62;
    dept.x = Math.round(Math.cos(angle) * RING * 10) / 10;
    dept.y = Math.round(Math.sin(angle) * RING * 10) / 10;
    dept.h = 0;
    dept.seed = i * 97 + 13;
  });

  const state = {
    canvas: null,
    ctx: null,
    width: 0,
    height: 0,
    dpr: 1,
    hw: 40,
    ox: 0,
    oy: 0,
    labels: {},
    allocation: {},
    visible: {},
    teamSize: 2,
    ended: false,
    dead: false,
    hovered: null,
    particles: [],
    users: [],
    pulses: [],
    banner: null,
    running: false,
    inView: true,
    raf: 0,
    time: 0,
  };

  const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  function project(x, y, z = 0) {
    return [state.ox + (x - y) * state.hw, state.oy + (x + y) * state.hw * 0.5 - z * (state.hw / 40)];
  }

  function unproject(sx, sy) {
    const dx = (sx - state.ox) / state.hw;
    const dy = (sy - state.oy) / (state.hw * 0.5);
    return [(dx + dy) / 2, (dy - dx) / 2];
  }

  function poly(ctx, points) {
    ctx.beginPath();
    points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
  }

  function seeded(seed) {
    const v = Math.sin(seed * 12.9898) * 43758.5453;
    return v - Math.floor(v);
  }

  // Box with footprint (x, y)-(x+w, y+d), base z and height h (height in world px).
  function box(ctx, x, y, w, d, z, h, palette, opts = {}) {
    const p = (X, Y, Z) => project(X, Y, Z);
    const top = [p(x, y, z + h), p(x + w, y, z + h), p(x + w, y + d, z + h), p(x, y + d, z + h)];
    const left = [p(x, y + d, z), p(x + w, y + d, z), p(x + w, y + d, z + h), p(x, y + d, z + h)];
    const right = [p(x + w, y, z), p(x + w, y + d, z), p(x + w, y + d, z + h), p(x + w, y, z + h)];

    ctx.fillStyle = palette.left;
    poly(ctx, left);
    ctx.fill();
    ctx.fillStyle = palette.right;
    poly(ctx, right);
    ctx.fill();
    ctx.fillStyle = palette.top;
    poly(ctx, top);
    ctx.fill();

    if (opts.windows && h > 10) {
      const floors = Math.floor(h / 9);
      for (let f = 1; f < floors; f++) {
        const zz = z + f * 9;
        for (const [face, ax, ay, bx, by] of [
          ["left", x, y + d, x + w, y + d],
          ["right", x + w, y, x + w, y + d],
        ]) {
          const len = face === "left" ? w : d;
          const count = Math.max(1, Math.round(len * 4));
          for (let k = 0; k < count; k++) {
            const lit = seeded(opts.seed + f * 31 + k * 7 + (face === "left" ? 3 : 5)) > 0.55;
            const t0 = (k + 0.2) / count;
            const t1 = (k + 0.75) / count;
            const a = p(ax + (bx - ax) * t0, ay + (by - ay) * t0, zz);
            const b = p(ax + (bx - ax) * t1, ay + (by - ay) * t1, zz);
            const c = p(ax + (bx - ax) * t1, ay + (by - ay) * t1, zz + 4);
            const e = p(ax + (bx - ax) * t0, ay + (by - ay) * t0, zz + 4);
            ctx.fillStyle = lit ? opts.windowColor || "rgba(186,230,253,0.55)" : "rgba(255,255,255,0.05)";
            poly(ctx, [a, b, c, e]);
            ctx.fill();
          }
        }
      }
    }

    ctx.strokeStyle = opts.edge || "rgba(255,255,255,0.07)";
    ctx.lineWidth = opts.edgeWidth || 1;
    poly(ctx, top);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(...left[0]);
    ctx.lineTo(...left[3]);
    ctx.moveTo(...left[1]);
    ctx.lineTo(...left[2]);
    ctx.moveTo(...right[0]);
    ctx.lineTo(...right[3]);
    ctx.stroke();
    return top;
  }

  const PALETTES = {
    platform: { top: "#2a2e35", left: "#1d2025", right: "#16191d" },
    concrete: { top: "#4a515c", left: "#363b44", right: "#2a2e35" },
    glass: { top: "#56708a", left: "#2f4256", right: "#243444" },
    dark: { top: "#3a4049", left: "#2a2f37", right: "#1f2329" },
    teal: { top: "#3fe9c0", left: "#1f9c80", right: "#16775f" },
  };

  function deptShare(key) {
    const total = Object.values(state.allocation).reduce((s, v) => s + (Number(v) || 0), 0);
    return total > 0 ? (Number(state.allocation[key]) || 0) / total : 0;
  }

  function topDept() {
    let best = null;
    let bestVal = -1;
    DEPTS.forEach((d) => {
      const v = Number(state.allocation[d.key]) || 0;
      if (v > bestVal) {
        bestVal = v;
        best = d.key;
      }
    });
    return bestVal > 0 ? best : null;
  }

  function drawBuilding(ctx, dept, intensity, active) {
    const { x, y } = dept;
    const h = dept.h;
    const edge = active ? `rgba(${TEAL_RGB},0.9)` : undefined;
    const glowWin = active ? `rgba(${TEAL_RGB},0.75)` : undefined;
    const blink = (offset) => (Math.sin(state.time * 3 + offset) + 1) / 2;
    let topZ = 6;

    switch (dept.style) {
      case "lab": {
        box(ctx, x - 0.95, y - 0.95, 0.85, 0.85, 6, 18 + h * 0.6, PALETTES.glass, { windows: true, seed: dept.seed, edge, windowColor: glowWin });
        box(ctx, x + 0.1, y - 0.95, 0.85, 1.0, 6, 26 + h, PALETTES.glass, { windows: true, seed: dept.seed + 1, edge, windowColor: glowWin });
        box(ctx, x - 0.95, y + 0.1, 1.9, 0.85, 6, 12 + h * 0.4, PALETTES.concrete, { windows: true, seed: dept.seed + 2, edge, windowColor: glowWin });
        topZ = 32 + h;
        break;
      }
      case "tower": {
        const th = 40 + h * 1.5;
        box(ctx, x - 0.9, y - 0.9, 1.8, 1.8, 6, 10, PALETTES.dark, { edge });
        box(ctx, x - 0.45, y - 0.45, 0.9, 0.9, 16, th, PALETTES.concrete, { windows: true, seed: dept.seed, edge, windowColor: glowWin });
        const [ax, ay] = project(x, y, 16 + th);
        const [bx, by] = project(x, y, 16 + th + 22);
        ctx.strokeStyle = "rgba(255,255,255,0.5)";
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
        ctx.fillStyle = `rgba(248,113,113,${0.35 + blink(dept.seed) * 0.65})`;
        ctx.beginPath();
        ctx.arc(bx, by, 2.6, 0, Math.PI * 2);
        ctx.fill();
        topZ = 16 + th + 22;
        break;
      }
      case "datacenter": {
        box(ctx, x - 1.0, y - 1.0, 2.0, 2.0, 6, 4, PALETTES.dark, { edge });
        const rackH = 14 + h * 0.5;
        for (let r = 0; r < 3; r++) {
          for (let c = 0; c < 2; c++) {
            const rx = x - 0.9 + c * 0.95;
            const ry = y - 0.9 + r * 0.62;
            box(ctx, rx, ry, 0.8, 0.48, 10, rackH, PALETTES.dark, { edge });
            for (let l = 0; l < 3; l++) {
              const on = blink(dept.seed + r * 3 + c * 5 + l * 1.7) > 0.4;
              const [lx, ly] = project(rx + 0.8, ry + 0.12 + l * 0.12, 10 + rackH * 0.65);
              ctx.fillStyle = on ? `rgba(${TEAL_RGB},0.95)` : "rgba(255,255,255,0.12)";
              ctx.fillRect(lx - 1, ly - 1, 2.2, 2.2);
            }
          }
        }
        topZ = 10 + rackH;
        break;
      }
      case "vault": {
        const vh = 16 + h * 0.6;
        box(ctx, x - 1.0, y - 1.0, 2.0, 2.0, 6, vh, PALETTES.concrete, { edge });
        box(ctx, x - 0.55, y - 0.55, 1.1, 1.1, 6 + vh, 10 + h * 0.3, PALETTES.dark, { edge });
        const [sx, sy] = project(x, y, 6 + vh + 10 + h * 0.3);
        ctx.fillStyle = active ? TEAL : "rgba(255,255,255,0.55)";
        ctx.beginPath();
        ctx.moveTo(sx, sy - 7);
        ctx.lineTo(sx + 6, sy - 4);
        ctx.quadraticCurveTo(sx + 5, sy + 4, sx, sy + 7);
        ctx.quadraticCurveTo(sx - 5, sy + 4, sx - 6, sy - 4);
        ctx.closePath();
        ctx.fill();
        topZ = 6 + vh + 10 + h * 0.3;
        break;
      }
      case "warehouse": {
        const wh = 12 + h * 0.5;
        for (let r = 0; r < 3; r++) {
          box(ctx, x - 1.0, y - 1.0 + r * 0.7, 2.0, 0.55, 6, wh, PALETTES.concrete, { windows: true, seed: dept.seed + r, edge, windowColor: glowWin });
        }
        topZ = 6 + wh;
        break;
      }
      case "offices": {
        const n = Math.max(1, Math.min(6, Math.round(state.teamSize)));
        const oh = 12 + h * 0.7;
        for (let i = 0; i < n; i++) {
          const ox = x - 0.95 + (i % 3) * 0.66;
          const oy = y - 0.8 + Math.floor(i / 3) * 0.9;
          box(ctx, ox, oy, 0.52, 0.6, 6, oh * (0.75 + seeded(dept.seed + i) * 0.4), PALETTES.glass, { windows: true, seed: dept.seed + i, edge, windowColor: glowWin });
        }
        topZ = 6 + oh * 1.15;
        break;
      }
      case "hq":
      default: {
        const hh = 22 + h * 1.1;
        box(ctx, x - 0.8, y - 0.8, 1.6, 1.6, 6, hh, PALETTES.dark, { windows: true, seed: dept.seed, edge, windowColor: glowWin || "rgba(250,204,21,0.5)" });
        const [fx, fy] = project(x - 0.6, y - 0.6, 6 + hh);
        ctx.strokeStyle = "rgba(255,255,255,0.6)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(fx, fy);
        ctx.lineTo(fx, fy - 18);
        ctx.stroke();
        ctx.fillStyle = TEAL;
        const wave = Math.sin(state.time * 4) * 1.5;
        ctx.beginPath();
        ctx.moveTo(fx, fy - 18);
        ctx.lineTo(fx + 10, fy - 15 + wave);
        ctx.lineTo(fx, fy - 12);
        ctx.closePath();
        ctx.fill();
        topZ = 6 + hh + 18;
        break;
      }
    }
    dept.topZ = topZ;
  }

  function drawPlatform(ctx, dept, active, hovered) {
    const s = 1.35;
    if (active || hovered) {
      const glow = active ? 0.22 : 0.12;
      ctx.save();
      ctx.shadowColor = `rgba(${TEAL_RGB},0.8)`;
      ctx.shadowBlur = 24;
      ctx.fillStyle = `rgba(${TEAL_RGB},${glow})`;
      poly(ctx, [project(dept.x - s - 0.15, dept.y - s - 0.15), project(dept.x + s + 0.15, dept.y - s - 0.15), project(dept.x + s + 0.15, dept.y + s + 0.15), project(dept.x - s - 0.15, dept.y + s + 0.15)]);
      ctx.fill();
      ctx.restore();
    }
    box(ctx, dept.x - s, dept.y - s, s * 2, s * 2, 0, 6, active ? { top: "#1f3a35", left: "#163029", right: "#11241f" } : PALETTES.platform, {
      edge: active || hovered ? `rgba(${TEAL_RGB},0.95)` : "rgba(255,255,255,0.08)",
      edgeWidth: active ? 1.6 : 1,
    });
  }

  function pipePath(dept) {
    return [[0, 0], [dept.x, 0], [dept.x, dept.y]];
  }

  function pathPoint(path, u) {
    const segs = [];
    let total = 0;
    for (let i = 1; i < path.length; i++) {
      const len = Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
      segs.push(len);
      total += len;
    }
    let dist = u * total;
    for (let i = 0; i < segs.length; i++) {
      if (dist <= segs[i] || i === segs.length - 1) {
        const t = segs[i] ? Math.min(1, dist / segs[i]) : 0;
        return [path[i][0] + (path[i + 1][0] - path[i][0]) * t, path[i][1] + (path[i + 1][1] - path[i][1]) * t];
      }
      dist -= segs[i];
    }
    return path[path.length - 1];
  }

  function drawPipes(ctx) {
    const best = topDept();
    DEPTS.forEach((dept) => {
      const pts = pipePath(dept).map(([x, y]) => project(x, y, 0));
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = "#0d0f12";
      ctx.lineWidth = 7;
      ctx.beginPath();
      pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.stroke();
      const share = deptShare(dept.key);
      const strong = dept.key === best || dept.key === state.hovered;
      ctx.strokeStyle = `rgba(${TEAL_RGB},${strong ? 0.85 : 0.18 + share * 1.2})`;
      ctx.lineWidth = strong ? 2.4 : 1.6;
      if (strong) {
        ctx.save();
        ctx.shadowColor = `rgba(${TEAL_RGB},0.9)`;
        ctx.shadowBlur = 10;
      }
      ctx.beginPath();
      pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.stroke();
      if (strong) ctx.restore();
    });
  }

  function syncParticles() {
    const wanted = [];
    DEPTS.forEach((dept) => {
      const n = state.allocation[dept.key] ? 1 + Math.round(deptShare(dept.key) * 14) : 0;
      for (let i = 0; i < n; i++) wanted.push(dept.key);
    });
    const byDept = {};
    state.particles.forEach((p) => (byDept[p.key] = (byDept[p.key] || 0) + 1));
    const target = {};
    wanted.forEach((k) => (target[k] = (target[k] || 0) + 1));
    state.particles = state.particles.filter((p) => {
      if ((target[p.key] || 0) <= 0) return false;
      target[p.key] -= 1;
      return true;
    });
    Object.entries(target).forEach(([key, n]) => {
      for (let i = 0; i < n; i++) state.particles.push({ key, u: Math.random(), speed: 0.12 + Math.random() * 0.1 });
    });
  }

  function drawParticles(ctx, dt) {
    const deptByKey = Object.fromEntries(DEPTS.map((d) => [d.key, d]));
    const color = state.dead ? "248,113,113" : TEAL_RGB;
    state.particles.forEach((p) => {
      if (!reduceMotion) p.u = (p.u + dt * p.speed) % 1;
      const dept = deptByKey[p.key];
      if (!dept) return;
      const [wx, wy] = pathPoint(pipePath(dept), p.u);
      const [sx, sy] = project(wx, wy, 2);
      const g = ctx.createRadialGradient(sx, sy, 0, sx, sy, 6);
      g.addColorStop(0, `rgba(${color},0.95)`);
      g.addColorStop(1, `rgba(${color},0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(sx, sy, 6, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  function syncUsers() {
    const users = Number(state.visible.users) || 0;
    const n = Math.max(3, Math.min(70, Math.round(Math.log2(users + 1) * 5)));
    while (state.users.length < n) {
      state.users.push({ a: Math.random() * Math.PI * 2, r: 1.9 + Math.random() * 1.6, speed: (Math.random() < 0.5 ? -1 : 1) * (0.08 + Math.random() * 0.12), hue: Math.random() });
    }
    state.users.length = n;
  }

  function drawUsers(ctx, dt) {
    state.users.forEach((u) => {
      if (!reduceMotion) u.a += u.speed * dt;
      const [sx, sy] = project(Math.cos(u.a) * u.r, Math.sin(u.a) * u.r, 0);
      ctx.fillStyle = u.hue > 0.7 ? "rgba(255,255,255,0.85)" : `rgba(${TEAL_RGB},0.8)`;
      ctx.beginPath();
      ctx.arc(sx, sy - 2, 1.8, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  function drawCore(ctx) {
    const [cx, cy] = project(0, 0, 0);
    const rx = 1.5 * Math.SQRT2 * state.hw;
    const ry = rx / 2;
    const color = state.dead ? "248,113,113" : TEAL_RGB;

    ctx.save();
    ctx.fillStyle = "#16191d";
    ctx.beginPath();
    ctx.ellipse(cx, cy + 6, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#23272e";
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowColor = `rgba(${color},0.9)`;
    ctx.shadowBlur = 18;
    ctx.strokeStyle = `rgba(${color},0.9)`;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();

    // runway gauge on the core rim
    const runway = Number(state.visible.runwayMonths) || 0;
    const pct = state.visible.runwayCapped ? 1 : Math.max(0, Math.min(1, runway / 12));
    ctx.strokeStyle = "rgba(255,255,255,0.08)";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx * 0.72, ry * 0.72, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = pct < 0.25 ? "#f87171" : pct < 0.5 ? "#facc15" : TEAL;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx * 0.72, ry * 0.72, 0, -Math.PI / 2, -Math.PI / 2 + pct * Math.PI * 2);
    ctx.stroke();

    const bob = reduceMotion ? 0 : Math.sin(state.time * 2) * 3;
    const discY = cy - 34 - bob;
    const r = state.hw * 0.62;
    ctx.save();
    ctx.shadowColor = `rgba(${color},0.9)`;
    ctx.shadowBlur = 30;
    const g = ctx.createRadialGradient(cx, discY - r * 0.3, r * 0.1, cx, discY, r);
    g.addColorStop(0, state.dead ? "#fca5a5" : "#7ff5d6");
    g.addColorStop(1, state.dead ? "#b91c1c" : "#14a37f");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, discY, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ctx.strokeStyle = `rgba(${color},0.35)`;
    ctx.setLineDash([2, 4]);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx, discY + r);
    ctx.stroke();
    ctx.setLineDash([]);

    const s = r / 18;
    ctx.fillStyle = "#0b1512";
    ctx.beginPath();
    ctx.moveTo(cx + 2 * s, discY - 11 * s);
    ctx.lineTo(cx - 6 * s, discY + 2 * s);
    ctx.lineTo(cx - 0.5 * s, discY + 2 * s);
    ctx.lineTo(cx - 2 * s, discY + 11 * s);
    ctx.lineTo(cx + 6 * s, discY - 2 * s);
    ctx.lineTo(cx + 0.5 * s, discY - 2 * s);
    ctx.closePath();
    ctx.fill();
    state.coreTop = [cx, discY - r];
  }

  function card(ctx, x, y, lines, { accent = TEAL, highlight = false } = {}) {
    ctx.font = "600 11px Inter, system-ui, sans-serif";
    const widths = lines.map((l, i) => {
      ctx.font = i === 0 ? "600 11px Inter, system-ui, sans-serif" : "500 10.5px Inter, system-ui, sans-serif";
      return ctx.measureText(l).width;
    });
    const w = Math.max(...widths) + 30;
    const h = 10 + lines.length * 15;
    const left = Math.max(6, Math.min(state.width - w - 6, x - w / 2));
    const top = Math.max(6, y - h);
    ctx.fillStyle = highlight ? "rgba(20,38,34,0.95)" : "rgba(22,25,29,0.92)";
    ctx.strokeStyle = highlight ? `rgba(${TEAL_RGB},0.8)` : "rgba(255,255,255,0.1)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(left, top, w, h, 6) : ctx.rect(left, top, w, h);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = accent;
    ctx.fillRect(left + 9, top + 10, 6, 6);
    lines.forEach((line, i) => {
      ctx.font = i === 0 ? "600 11px Inter, system-ui, sans-serif" : "500 10.5px Inter, system-ui, sans-serif";
      ctx.fillStyle = i === 0 ? "#e8ecef" : "#9aa3ad";
      ctx.fillText(line, left + 21, top + 17 + i * 15);
    });
    return { left, top, w, h };
  }

  function money(n) {
    return `$${Math.round(Number(n) || 0).toLocaleString()}`;
  }

  function drawLabels(ctx) {
    const best = topDept();
    DEPTS.forEach((dept) => {
      const [bx, by] = project(dept.x, dept.y, dept.topZ || 30);
      const cardY = by - 26;
      const amount = Number(state.allocation[dept.key]) || 0;
      const share = Math.round(deptShare(dept.key) * 100);
      const hovered = state.hovered === dept.key;
      const compact = state.width < 600 && !hovered;
      const lines = compact
        ? [`${state.labels[dept.key] || dept.name} ${share}%`]
        : [state.labels[dept.key] || dept.name, `${money(amount)} · ${share}%`];
      if (hovered) lines.push(dept.desc);
      ctx.strokeStyle = "rgba(255,255,255,0.28)";
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(bx, by - 2);
      ctx.lineTo(bx, cardY);
      ctx.stroke();
      ctx.setLineDash([]);
      card(ctx, bx, cardY, lines, { highlight: dept.key === best || hovered, accent: amount ? TEAL : "#4b5563" });
    });
    if (state.coreTop) {
      const v = state.visible;
      const runwayText = `${v.runwayMonths ?? 0}${v.runwayCapped ? "+" : ""} mo runway`;
      card(ctx, state.coreTop[0], state.coreTop[1] - 12, state.width < 600
        ? [`${money(v.cash)} · ${runwayText}`]
        : ["Cash core", `${money(v.cash)} · ${runwayText}`], { highlight: true, accent: state.dead ? "#f87171" : TEAL });
    }
  }

  function drawGround(ctx) {
    const g = ctx.createRadialGradient(state.width / 2, state.height * 0.55, 20, state.width / 2, state.height * 0.55, state.width * 0.7);
    g.addColorStop(0, "#1e2227");
    g.addColorStop(1, "#121417");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, state.width, state.height);
    const N = 9;
    ctx.strokeStyle = "rgba(255,255,255,0.035)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = -N; i <= N; i++) {
      ctx.moveTo(...project(i, -N));
      ctx.lineTo(...project(i, N));
      ctx.moveTo(...project(-N, i));
      ctx.lineTo(...project(N, i));
    }
    ctx.stroke();
  }

  function drawPulses(ctx) {
    const now = performance.now();
    state.pulses = state.pulses.filter((p) => now - p.t0 < 1800);
    const [cx, cy] = project(0, 0, 0);
    state.pulses.forEach((p) => {
      const t = (now - p.t0) / 1800;
      const rx = (1 + t * 9) * Math.SQRT2 * state.hw;
      ctx.strokeStyle = `rgba(${p.color},${(1 - t) * 0.8})`;
      ctx.lineWidth = 3 * (1 - t) + 1;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, rx / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
    });
    if (state.banner && now - state.banner.t0 < 3200) {
      const t = (now - state.banner.t0) / 3200;
      const alpha = t < 0.1 ? t * 10 : t > 0.8 ? (1 - t) * 5 : 1;
      ctx.globalAlpha = alpha;
      ctx.font = "700 13px Inter, system-ui, sans-serif";
      const w = ctx.measureText(state.banner.text).width + 28;
      const x = state.width / 2 - w / 2;
      ctx.fillStyle = "rgba(18,20,23,0.92)";
      ctx.strokeStyle = `rgba(${state.banner.color},0.9)`;
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(x, 14, w, 30, 15) : ctx.rect(x, 14, w, 30);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = `rgb(${state.banner.color})`;
      ctx.fillText(state.banner.text, x + 14, 34);
      ctx.globalAlpha = 1;
    }
  }

  function drawDeadOverlay(ctx) {
    ctx.fillStyle = "rgba(10,10,12,0.45)";
    ctx.fillRect(0, 0, state.width, state.height);
    ctx.font = "800 22px Inter, system-ui, sans-serif";
    ctx.fillStyle = "#f87171";
    const text = "STARTUP SHUT DOWN";
    ctx.fillText(text, state.width / 2 - ctx.measureText(text).width / 2, state.height - 28);
  }

  let last = performance.now();
  function frame(now) {
    state.raf = 0;
    if (!state.ctx) return;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    state.time += dt;
    const ctx = state.ctx;
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    ctx.clearRect(0, 0, state.width, state.height);
    if (state.dead && "filter" in ctx) ctx.filter = "grayscale(0.85)";
    drawGround(ctx);
    drawPipes(ctx);
    drawParticles(ctx, dt);

    const maxAmount = Math.max(1, ...DEPTS.map((d) => Number(state.allocation[d.key]) || 0));
    const best = topDept();
    const sorted = [...DEPTS, { key: "__core", x: 0, y: 0 }].sort((a, b) => a.x + a.y - (b.x + b.y));
    sorted.forEach((dept) => {
      if (dept.key === "__core") {
        drawUsers(ctx, dt);
        drawCore(ctx);
        return;
      }
      const target = ((Number(state.allocation[dept.key]) || 0) / maxAmount) * 60;
      dept.h += (target - dept.h) * Math.min(1, dt * 5);
      drawPlatform(ctx, dept, dept.key === best, state.hovered === dept.key);
      drawBuilding(ctx, dept, target / 60, dept.key === best || state.hovered === dept.key);
    });
    if ("filter" in ctx) ctx.filter = "none";
    drawLabels(ctx);
    drawPulses(ctx);
    if (state.dead) drawDeadOverlay(ctx);
    schedule();
  }

  function schedule() {
    if (state.raf || !state.running || !state.inView || document.hidden) return;
    state.raf = requestAnimationFrame(frame);
  }

  function resize() {
    const canvas = state.canvas;
    if (!canvas) return;
    const rect = canvas.parentElement.getBoundingClientRect();
    const width = Math.max(320, rect.width);
    const height = Math.round(Math.max(340, Math.min(560, width * 0.56)));
    state.dpr = Math.min(2, window.devicePixelRatio || 1);
    state.width = width;
    state.height = height;
    canvas.width = Math.round(width * state.dpr);
    canvas.height = Math.round(height * state.dpr);
    canvas.style.height = `${height}px`;
    const extentX = (RING + 1.6) * Math.SQRT2;
    state.hw = Math.min(width / (2 * extentX + 0.6), (height - 150) / ((RING + 1.6) * Math.SQRT2));
    state.ox = width / 2;
    state.oy = height / 2 + 50;
    schedule();
  }

  function onMove(event) {
    const rect = state.canvas.getBoundingClientRect();
    const [wx, wy] = unproject(event.clientX - rect.left, event.clientY - rect.top);
    let hit = null;
    DEPTS.forEach((dept) => {
      if (Math.abs(wx - dept.x) < 1.5 && Math.abs(wy - dept.y) < 1.5) hit = dept.key;
    });
    if (!hit) {
      // buildings extend upward: also test a point lower on screen (taller hit area)
      const [wx2, wy2] = unproject(event.clientX - rect.left, event.clientY - rect.top + 40);
      DEPTS.forEach((dept) => {
        if (Math.abs(wx2 - dept.x) < 1.3 && Math.abs(wy2 - dept.y) < 1.3) hit = dept.key;
      });
    }
    if (hit !== state.hovered) {
      state.hovered = hit;
      state.canvas.style.cursor = hit ? "pointer" : "default";
    }
  }

  function mount(canvas) {
    if (!canvas || state.canvas === canvas) return;
    state.canvas = canvas;
    state.ctx = canvas.getContext("2d");
    state.running = true;
    new ResizeObserver(resize).observe(canvas.parentElement);
    if ("IntersectionObserver" in window) {
      new IntersectionObserver((entries) => {
        state.inView = entries[0].isIntersecting;
        schedule();
      }).observe(canvas);
    }
    document.addEventListener("visibilitychange", schedule);
    canvas.addEventListener("mousemove", onMove);
    canvas.addEventListener("mouseleave", () => {
      state.hovered = null;
    });
    canvas.addEventListener("click", () => {
      if (state.hovered && typeof api.onSelect === "function") api.onSelect(state.hovered);
    });
    resize();
  }

  function update({ categories = [], allocation, visible = {}, teamSize, ended, dead } = {}) {
    state.labels = Object.fromEntries(categories.map((c) => [c.key, c.label]));
    state.allocation = allocation || Object.fromEntries(categories.map((c) => [c.key, Number(c.amount) || 0]));
    state.visible = visible;
    if (teamSize) state.teamSize = Number(teamSize) || 2;
    state.ended = Boolean(ended);
    state.dead = Boolean(dead);
    syncParticles();
    syncUsers();
    schedule();
  }

  function setAllocation(allocation) {
    state.allocation = { ...allocation };
    syncParticles();
    schedule();
  }

  function pulse(type, text) {
    const color = EVENT_COLORS[type] || TEAL_RGB;
    state.pulses.push({ t0: performance.now(), color });
    if (text) state.banner = { text, color, t0: performance.now() };
    schedule();
  }

  const api = { mount, update, setAllocation, pulse, onSelect: null };
  window.SimWorld = api;
})();
