// =============================================
//  STARTUP SANDBOX — simulation.js
//  Interactive Founder Decision Simulator
// =============================================

const $ = (id) => document.getElementById(id);

function apiUrl(path) {
  const base = window.API_BASE_URL || (window.location.protocol === "file:" ? "http://localhost:3000" : "");
  return `${base}${path}`;
}

let usersChartInst = null;
let revenueChartInst = null;
let runwayChartInst = null;
let equityChartInst = null;
let currentSimState = null;
let countdownTimer = null;
let selectedActorDecision = null;
let simJourney = [];
let hudValues = {};
let customerTypeTouched = false;

function isEnded(data) {
  return Boolean(data?.status) && data.status !== "alive";
}

// ─────────────────────────────────────────────
// UI HELPERS
// ─────────────────────────────────────────────

const ui = {
  simBtn: $("simBtn"),
};

function setStatus(msg) {
  const text = String(msg || "").replace(/[⏳✓]/g, "").trim();
  const el = $("simStatus");
  if (el) {
    el.textContent = text;
    el.hidden = !text;
    el.classList.toggle("is-empty", !text);
  }
  const hud = $("hudStatus");
  if (hud) hud.textContent = text;
}

function clamp(value, min = 0, max = 100) {
  return Math.max(min, Math.min(max, Number(value) || 0));
}

function formatMoney(value) {
  return `$${Math.round(Number(value) || 0).toLocaleString()}`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const EFFECT_WEIGHTS = {
  cash: 0.002,
  funding: 0.0015,
  revenue: 0.006,
  valuation: 0.00002,
  customer_count: 0.55,
  users: 0.55,
  retention: 1.4,
  nps: 1.1,
  morale: 0.95,
  investor_confidence: 1.35,
  product_quality: 1.25,
  innovation_score: 1.05,
  runway: 5,
  burn_rate: -0.015,
  churn_rate: -1.5,
  founder_stress: -1.1,
  burnout_risk: -1.2,
  tech_debt: -0.8,
  competition_pressure: -0.45,
  regulatory_risk: -0.55,
  reputation: 0.9,
  founder_credibility: 0.9,
  market_share: 1,
};

function scoreEffects(effects = {}) {
  return Object.entries(effects).reduce((sum, [key, value]) => {
    return sum + (EFFECT_WEIGHTS[key] || 0) * Number(value || 0);
  }, 0);
}

function analyzeChoices(data) {
  const scenarioChoices = data.modelScenario?.choices || [];
  const roundChoices = data.round?.choices || [];
  const byKey = new Map(scenarioChoices.map((choice) => [choice.key, choice]));

  const analyses = roundChoices.map((choice) => {
    const scenarioChoice = byKey.get(choice.key) || scenarioChoices.find((item) => item.label === choice.label) || {};
    const outcomes = scenarioChoice.outcomes || [];
    const expected = outcomes.reduce((sum, outcome) => {
      return sum + Number(outcome.weight || 0) * scoreEffects(outcome.effects || {});
    }, 0);
    const downside = outcomes
      .filter((outcome) => outcome.sentiment === "negative")
      .reduce((sum, outcome) => sum + Number(outcome.weight || 0), 0);
    const upside = outcomes
      .filter((outcome) => outcome.sentiment === "positive")
      .reduce((sum, outcome) => sum + Number(outcome.weight || 0), 0);
    const strategicScore = clamp(50 + expected * 2.4 - downside * 18 + upside * 10);
    const bestOutcome = [...outcomes].sort((a, b) => Number(b.weight || 0) - Number(a.weight || 0))[0];
    const worstOutcome = outcomes.find((outcome) => outcome.sentiment === "negative");

    return {
      ...choice,
      scenarioChoice,
      outcomes,
      expected,
      downside,
      upside,
      strategicScore,
      bestOutcome,
      worstOutcome,
    };
  });

  return analyses.sort((a, b) => b.strategicScore - a.strategicScore);
}

function choiceRationale(choice, rank) {
  if (rank === 0) {
    return `Best risk-adjusted move: ${choice.bestOutcome?.narrative || choice.description || "it improves the next decision set without taking reckless downside."}`;
  }
  if (choice.worstOutcome) {
    return `Not first pick because ${choice.worstOutcome.narrative || "its downside can weaken future optionality."}`;
  }
  return `Useful, but lower leverage than the recommendation in this round.`;
}

function collectFounder() {
  return {
    name: "Founder",
    money: Number($("money")?.value || 25000),
    monthlyBurn: Number($("monthlyBurn")?.value || 4000),
    teamSize: Number($("teamSize")?.value || 2),
    technicalCofounder: $("technicalCofounder")?.value || "Yes",
    founderType: $("founderType")?.value || "College student",
    country: $("country")?.value.trim() || "India",
    riskTolerance: $("riskTolerance")?.value || "Medium",
    audience: $("audience")?.value || "No audience",
    industryExperience: $("industryExperience")?.value || "Medium",
    timeCommitment: $("timeCommitment")?.value || "Part-time",
    personality: $("personality")?.value || "Visionary founder",
    simulationMonths: Math.max(1, Math.min(24, Number($("simulationMonths")?.value || 24))),
  };
}

function collectStartup() {
  return {
    idea: $("idea")?.value.trim(),
    startupStage: $("startupStage")?.value || "Idea",
    stage: $("startupStage")?.value || "Idea",
    industry: $("industry")?.value.trim(),
    customerType: $("customerType")?.value || "B2B",
    businessModel: $("businessModel")?.value || "Subscription",
    aiDependency: $("aiDependency")?.value || "Medium",
    productType: $("productType")?.value || "Software",
    revenueModel: $("revenueModel")?.value.trim(),
    simulationMonths: Math.max(1, Math.min(24, Number($("simulationMonths")?.value || 24))),
  };
}

function startSimulation() {
  runSimulation();
}

// ─────────────────────────────────────────────
// RENDER METRICS
// ─────────────────────────────────────────────

function renderMetrics(data) {
  const metricsGrid = $("simMetricsGrid");
  if (!metricsGrid) return;
  const visible = data.visible || {};
  const tm = data.topMetrics || {};

  const survivability =
    tm.survivabilityScore ?? visible.healthScore ?? "--";

  const funding =
    tm.fundingLikelihood ?? visible.investorInterest ?? "--";

  const marketFit =
    tm.marketFitScore ?? visible.growth ?? visible.retention ?? "--";

  const burnRunway =
    tm.burnRunway ||
    (typeof visible.runwayMonths === "number"
      ? `${visible.runwayMonths}${visible.runwayCapped ? "+" : ""} months`
      : "--");

  const formatMetric = (value) =>
    typeof value === "number" ? `${value}/100` : value || "--";

  const metricsHTML = [
    {
      label: "Survivability",
      val: formatMetric(survivability),
      sub: "Failure resistance",
    },
    {
      label: "Funding Likelihood",
      val: formatMetric(funding),
      sub: "Investor readiness",
    },
    {
      label: "Market Fit Score",
      val: formatMetric(marketFit),
      sub: "Customer pull",
    },
    {
      label: "Burn Runway",
      val: burnRunway,
      sub: "Cash survival window",
    },
  ]
    .map(
      ({ label, val, sub }) => `
      <div class="sim-card metric-card">
        <div class="sim-card-title">${label}</div>
        <div class="metric-value">${val}</div>
        <div class="metric-sub">${sub}</div>
      </div>
    `
    )
    .join("");

  metricsGrid.innerHTML = metricsHTML;
  metricsGrid.style.gridTemplateColumns = "repeat(4, 1fr)";
}

// ─────────────────────────────────────────────
// RENDER TIMELINE
// ─────────────────────────────────────────────

function renderTimeline(data) {
  const timelineContainer = $("simTimeline");
  if (!timelineContainer) return;

  const visible = data.visible || {};
  const round = data.round || {};

  let timeline = data.timeline || [];

  if (!timeline.length && round.month) {
    timeline = [
      {
        period: `Month ${round.month}`,
        title: round.title || round.stage || "Current Phase",
        narrative: round.narrative || round.randomEvent || "",
        metrics: {
          users:
            visible.users != null
              ? `${Math.round(
                  Number(visible.users)
                ).toLocaleString()} users`
              : "--",

          revenue:
            visible.revenue != null
              ? `$${Math.round(
                  Number(visible.revenue)
                ).toLocaleString()} MRR`
              : "--",

          retention:
            visible.retention != null
              ? `${visible.retention}%`
              : "--",

          keyEvent: round.randomEvent || "",
        },
      },
    ];
  }

  const periodColors = [
    "var(--primary)",
    "var(--accent)",
    "var(--green)",
  ];

  if (!timeline.length) {
    timelineContainer.innerHTML = "";
    timelineContainer.style.display = "none";
    return;
  }

  timelineContainer.style.display = "flex";
  timelineContainer.innerHTML = timeline
    .map(
      (item, i) => `
      <div class="timeline-item">
        <div class="timeline-dot" style="border-color: ${periodColors[i % 3]}; color: ${periodColors[i % 3]};">
          ${item.period?.replace("Month ", "Mo ") || `P${i + 1}`}
        </div>

        <div class="timeline-content">
          <div class="timeline-title">
            ${item.title || item.period}
          </div>

          <div class="timeline-metrics">
            <div class="tm">
              <div class="tm-label">USERS</div>
              <div class="tm-val" style="color:${periodColors[i % 3]};">
                ${item.metrics?.users || "--"}
              </div>
            </div>

            <div class="tm">
              <div class="tm-label">REVENUE</div>
              <div class="tm-val" style="color:${periodColors[i % 3]};">
                ${item.metrics?.revenue || "--"}
              </div>
            </div>

            <div class="tm">
              <div class="tm-label">RETENTION</div>
              <div class="tm-val" style="color:${periodColors[i % 3]};">
                ${item.metrics?.retention || "--"}
              </div>
            </div>
          </div>

          <p class="card-text" style="margin-bottom:12px;">
            ${item.narrative || ""}
          </p>

          ${
            item.metrics?.keyEvent
              ? `
            <div class="event-note">
              KEY EVENT: ${escapeHtml(item.metrics.keyEvent)}
            </div>
          `
              : ""
          }
        </div>
      </div>
    `
    )
    .join("");
}

// ─────────────────────────────────────────────
// RENDER CHOICES
// ─────────────────────────────────────────────

function renderChoices(data) {
  const round = data.round || {};
  const budget = data.operatingBudget || {};
  const categories = budget.categories || [];
  const visible = data.visible || {};
  const question = data.strategicQuestion || {};
  const questionOptions = question.options || [];
  const actorOffer = data.pendingActorOffer || null;
  if (actorOffer && (!selectedActorDecision || selectedActorDecision.offerId !== actorOffer.id)) {
    selectedActorDecision = { offerId: actorOffer.id || "", action: "decline" };
  }

  const choicesContainer = $("simChoices");

  if (!choicesContainer) return;

  if (isEnded(data) || !categories.length) {
    choicesContainer.style.display = "none";
    return;
  }

  choicesContainer.style.display = "block";
  const suggestedSpend = Number(budget.suggestedSpend || 0);

  choicesContainer.innerHTML = `
    <div class="section-eyebrow" style="margin-bottom:16px;">
      // MONTH ${round.month || "?"} OPERATING REVIEW / ${data.maxMonths || 24} MONTH RUN
    </div>

    <div class="decision-shell">
      <div class="decision-head">
        <div>
          <div class="card-label primary-label">FOUNDER QUESTION + OPERATING BUDGET</div>
          <h3>${escapeHtml(round.title || "Operating Review")}</h3>
          <p class="card-text">${escapeHtml(round.narrative || "Allocate scarce resources, then let the month resolve.")}</p>
        </div>
        <div class="budget-total">
          <span>Target spend</span>
          <strong id="budgetTarget">${formatMoney(suggestedSpend)}</strong>
          <small>Cash: ${formatMoney(visible.cash)}</small>
        </div>
      </div>

      ${actorOffer ? `
        <section class="actor-offer">
          <div>
            <div class="card-label primary-label">${escapeHtml(actorOffer.title || "Agent notification")}</div>
            <h4>${escapeHtml(actorOffer.from || "Startup network")}</h4>
            <p>${escapeHtml(actorOffer.message || "")}</p>
            ${Number(actorOffer.amount || 0) ? `
              <small>${formatMoney(actorOffer.amount)} for ${escapeHtml(actorOffer.dilution ?? "--")}% dilution</small>
            ` : ""}
          </div>
          <div class="actor-actions" data-offer-id="${escapeHtml(actorOffer.id || "")}">
            <button class="actor-action is-selected" type="button" data-actor-action="decline">${escapeHtml(actorOffer.declineLabel || "Decline")}</button>
            <button class="actor-action" type="button" data-actor-action="accept">${escapeHtml(actorOffer.acceptLabel || "Accept")}</button>
          </div>
        </section>
      ` : ""}

      ${questionOptions.length ? `
        <section class="strategic-question">
          <div class="card-label primary-label">SECTOR QUESTION ${escapeHtml(question.theme || "")}</div>
          <h4>${escapeHtml(question.prompt || "What is the founder move this month?")}</h4>
          <p>${escapeHtml(question.context || "")}</p>
          <div class="question-options">
            ${questionOptions.map((option, index) => `
              <button class="question-option ${index === 0 ? "is-selected" : ""}" type="button" data-answer-id="${escapeHtml(option.id)}">
                <span>${escapeHtml(option.id)}</span>
                <strong>${escapeHtml(option.label)}</strong>
                <small>${escapeHtml(option.description)}</small>
              </button>
            `).join("")}
          </div>
        </section>
      ` : ""}

      <p class="budget-teach">
        These sliders are only discretionary OpEx. COGS, fixed overhead, payroll fees, and tax still clear cash —
        profit is not selling price minus cost price.
      </p>

      <div class="budget-grid">
        ${categories.map((category) => `
          <label class="budget-row">
            <span>${escapeHtml(category.label)}</span>
            <input class="budget-range" data-budget-key="${escapeHtml(category.key)}" type="range" min="0" max="${Math.max(suggestedSpend, 1000)}" step="100" value="${Number(category.amount || 0)}">
            <input class="budget-input" data-budget-key="${escapeHtml(category.key)}" type="number" min="0" step="100" value="${Number(category.amount || 0)}">
          </label>
        `).join("")}
      </div>

      <div class="budget-footer">
        <div>
          <span class="budget-label">Allocated OpEx</span>
          <strong id="budgetAllocated">$0</strong>
          <small id="budgetWarning"></small>
        </div>
        <button id="submitBudgetBtn" class="sim-btn" type="button">Run This Month</button>
      </div>

      <div id="monthCountdown" class="countdown-strip" style="display:none;"></div>
    </div>
  `;

  const readAllocation = () => {
    const allocation = {};
    choicesContainer.querySelectorAll(".budget-input").forEach((input) => {
      allocation[input.dataset.budgetKey] = Math.max(0, Number(input.value || 0));
    });
    return allocation;
  };

  const updateTotals = () => {
    const allocation = readAllocation();
    const total = Object.values(allocation).reduce((sum, value) => sum + value, 0);
    const allocated = $("budgetAllocated");
    const warning = $("budgetWarning");
    if (allocated) allocated.textContent = formatMoney(total);
    window.SimWorld?.setAllocation(allocation);
    renderBudgetMix(categories, allocation, currentSimState);
    if (warning) {
      const forced = Number(currentSimState?.pnl?.totals?.fixed || 0)
        + Number(currentSimState?.pnl?.totals?.payrollTax || 0)
        + Number(currentSimState?.pnl?.totals?.salesTax || 0)
        + Number(currentSimState?.pnl?.totals?.cogs || 0);
      warning.textContent = total > Number(visible.cash || 0)
        ? "Over cash balance; engine will scale it down."
        : total < suggestedSpend * 0.55
          ? "Under-spending may protect cash but slow learning. Fixed costs and tax still hit."
          : forced
            ? `OpEx ${formatMoney(total)} · forced costs still ~${formatMoney(forced)} (COGS/fixed/tax)`
            : "";
    }
  };

  choicesContainer.querySelectorAll(".budget-range").forEach((range) => {
    range.addEventListener("input", () => {
      const input = choicesContainer.querySelector(`.budget-input[data-budget-key="${range.dataset.budgetKey}"]`);
      if (input) input.value = range.value;
      updateTotals();
    });
  });

  choicesContainer.querySelectorAll(".budget-input").forEach((input) => {
    input.addEventListener("input", () => {
      const range = choicesContainer.querySelector(`.budget-range[data-budget-key="${input.dataset.budgetKey}"]`);
      if (range) range.value = input.value;
      updateTotals();
    });
  });

  $("submitBudgetBtn")?.addEventListener("click", () => {
    const selected = choicesContainer.querySelector(".question-option.is-selected");
    advanceSimulation(readAllocation(), selected?.dataset.answerId || "A", selectedActorDecision);
  });

  choicesContainer.querySelectorAll(".question-option").forEach((btn) => {
    btn.addEventListener("click", () => {
      choicesContainer.querySelectorAll(".question-option").forEach((item) => item.classList.remove("is-selected"));
      btn.classList.add("is-selected");
    });
  });

  choicesContainer.querySelectorAll(".actor-action").forEach((btn) => {
    btn.addEventListener("click", () => {
      choicesContainer.querySelectorAll(".actor-action").forEach((item) => item.classList.remove("is-selected"));
      btn.classList.add("is-selected");
      selectedActorDecision = {
        offerId: btn.closest(".actor-actions")?.dataset.offerId || "",
        action: btn.dataset.actorAction || "decline",
      };
    });
  });

  updateTotals();
  renderCountdown(data);
}

function renderAgentNotification(data) {
  const panel = $("coachPanel");
  if (!panel) return;
  const offer = data.pendingActorOffer;
  const note = data.actorNote;
  const canResolveOffer = Boolean(offer && !isEnded(data));
  if (!offer && !note) {
    selectedActorDecision = null;
    panel.style.display = "none";
    panel.innerHTML = "";
    return;
  }
  panel.style.display = "block";
  if (offer && (!selectedActorDecision || selectedActorDecision.offerId !== offer.id)) {
    selectedActorDecision = { offerId: offer.id || "", action: "decline" };
  }
  panel.innerHTML = `
    <section class="agent-notification">
      <div>
        <div class="card-label primary-label">${escapeHtml(offer?.title || "Agent Decision Applied")}</div>
        <h3>${escapeHtml(offer?.from || "Startup network")}</h3>
        <p>${escapeHtml(offer?.message || note || "")}</p>
        ${Number(offer?.amount || 0) ? `
          <small>${formatMoney(offer.amount)} for ${escapeHtml(offer.dilution ?? "--")}% dilution</small>
        ` : ""}
      </div>
      ${canResolveOffer ? `
        <div class="actor-actions" data-offer-id="${escapeHtml(offer.id || "")}">
          <button class="actor-action ${selectedActorDecision?.action !== "accept" ? "is-selected" : ""}" type="button" data-actor-action="decline">${escapeHtml(offer.declineLabel || "Decline")}</button>
          <button class="actor-action ${selectedActorDecision?.action === "accept" ? "is-selected" : ""}" type="button" data-actor-action="accept">${escapeHtml(offer.acceptLabel || "Accept")}</button>
        </div>
      ` : offer ? `
        <div class="agent-final-note">Recorded in final report</div>
      ` : ""}
    </section>
  `;
  panel.querySelectorAll(".actor-action").forEach((btn) => {
    btn.addEventListener("click", () => {
      panel.querySelectorAll(".actor-action").forEach((item) => item.classList.remove("is-selected"));
      btn.classList.add("is-selected");
      selectedActorDecision = {
        offerId: btn.closest(".actor-actions")?.dataset.offerId || "",
        action: btn.dataset.actorAction || "decline",
      };
      document.getElementById("simChoices")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });
}

function renderWorldPanel(data) {
  const panel = $("worldPanel");
  if (!panel) return;
  const news = data.news || [];
  const pet = data.pet || {};
  const petEvents = pet.events || [];
  const showPet = Boolean(pet.profile);
  const marketEvent = data.marketEvent;
  const due = data.dueConsequences || [];
  const actors = data.actors || {};
  const hasActors = Boolean(actors.investor || actors.angel || actors.competitor);
  if (!news.length && !showPet && !marketEvent && !due.length && !hasActors) {
    panel.style.display = "none";
    return;
  }
  panel.style.display = "grid";
  panel.className = "world-grid office-world-grid";
  panel.innerHTML = `
    <section class="sim-card world-card actor-card">
      <div class="sim-card-title">PEOPLE IN THE BUILDING</div>
      <div class="actor-list">
        ${["investor", "angel", "competitor"].map((key) => actors[key] ? `
          <div class="actor-item is-${escapeHtml(key)}">
            <span>${escapeHtml(key)} · ${escapeHtml(actors[key].channel || "signal")}</span>
            <strong>${escapeHtml(actors[key].name)}</strong>
            <p>${escapeHtml(actors[key].mood || "")}</p>
            <small>Signal ${escapeHtml(actors[key].signal ?? "--")}/100</small>
          </div>
        ` : "").join("")}
      </div>
    </section>
    <section class="sim-card world-card">
      <div class="sim-card-title">NEWSROOM</div>
      <div class="news-list">
        ${marketEvent ? `
          <article class="news-item negative">
            <div>
              <span>Breaking event</span>
              <strong>${escapeHtml(marketEvent.title || "Market shock")}</strong>
              <p>${escapeHtml(marketEvent.message || "")}</p>
            </div>
            <small>${escapeHtml(marketEvent.type || "event")}</small>
          </article>
        ` : ""}
        ${due.map((item) => `
          <article class="news-item negative">
            <div>
              <span>Delayed consequence</span>
              <strong>${escapeHtml(item.type || "Risk surfaced")}</strong>
              <p>${escapeHtml(item.message || "")}</p>
            </div>
            <small>debt</small>
          </article>
        `).join("")}
        ${news.map((item) => `
          <article class="news-item ${escapeHtml(item.sentiment || "neutral")}">
            <div>
              <span>${escapeHtml(item.publication || "Startup Wire")}</span>
              <strong>${escapeHtml(item.headline || "")}</strong>
              <p>${escapeHtml(item.blurb || item.impact || "Market color hits the floor.")}</p>
            </div>
            <small>${escapeHtml(item.category || "market")}</small>
          </article>
        `).join("")}
      </div>
    </section>
    ${showPet ? `
    <section class="sim-card world-card">
      <div class="sim-card-title">CULTURE DESK</div>
      <div class="pet-profile">
        <span>${escapeHtml(pet.profile?.name || "Office pet")}</span>
        <strong>${escapeHtml(pet.profile?.breed || pet.profile?.species || "Culture companion")}</strong>
        <p>${escapeHtml(pet.profile?.personality || pet.status?.message || "Keeping team morale alive.")}</p>
      </div>
      ${petEvents.length ? `
        <div class="pet-events">
          ${petEvents.map((event) => `
            <div class="pet-event">
              <strong>${escapeHtml(event.event || event.pet || "Culture moment")}</strong>
              <p>${escapeHtml(event.narrative || "")}</p>
            </div>
          `).join("")}
        </div>
      ` : ""}
    </section>
    ` : ""}
  `;
}

function renderCountdown(data) {
  const el = $("monthCountdown");
  if (!el) return;
  if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
  if (!(data.history || []).length || isEnded(data) || document.body.classList.contains("reveal-open")) {
    el.style.display = "none";
    return;
  }
  let remaining = Number(data.countdownSeconds || 15);
  el.style.display = "flex";
  const paint = () => {
    el.innerHTML = `
      <span>Next operating month is live</span>
      <strong>${remaining}s pressure window</strong>
      <small>News, team signals, and investor pressure may shift before you submit.</small>
    `;
  };
  paint();
  countdownTimer = setInterval(() => {
    remaining -= 1;
    if (remaining <= 0) {
      clearInterval(countdownTimer);
      countdownTimer = null;
      remaining = 0;
    }
    paint();
  }, 1000);
}

function renderDecisionIntelligence(rankedChoices) {
  if (!rankedChoices.length) return "";
  return `
    <div class="decision-intel">
      <div class="intel-main">
        <div class="card-label primary-label">DECISION INTELLIGENCE</div>
        <h4>Best move: Option ${escapeHtml(rankedChoices[0].id)} / ${escapeHtml(rankedChoices[0].label)}</h4>
        <p>${escapeHtml(choiceRationale(rankedChoices[0], 0))}</p>
      </div>
      <div class="intel-list">
        ${rankedChoices.map((choice, index) => `
          <div class="intel-row ${index === 0 ? "is-best" : ""}">
            <span>${escapeHtml(choice.id)}</span>
            <div>
              <strong>${escapeHtml(index === 0 ? "Why pick it" : "Why not first")}</strong>
              <p>${escapeHtml(choiceRationale(choice, index))}</p>
            </div>
          </div>
        `).join("")}
      </div>
    </div>
  `;
}

// ─────────────────────────────────────────────
// RENDER LESSON
// ─────────────────────────────────────────────

function renderLesson(data) {
  const lesson = data.lesson || {};
  const autopsy = data.failureAutopsy || data.finalReport?.autopsy;
  const lessonContainer = $("simLesson");

  if (!lessonContainer) return;

  if (
    !lesson.beginnerChoice &&
    !lesson.smartChoice &&
    !lesson.why &&
    !autopsy
  ) {
    lessonContainer.style.display = "none";
    return;
  }

  lessonContainer.style.display = "block";

  lessonContainer.innerHTML = `
    <div class="section-eyebrow" style="margin-bottom:16px;">
      // DECISION DEBRIEF
    </div>

    <div class="debrief-card">
      ${autopsy ? `
        <div class="autopsy-banner">
          <div class="card-label">${escapeHtml(autopsy.title || "Failure autopsy")}</div>
          <h3>${escapeHtml(autopsy.headline || "")}</h3>
          <p class="card-text">${escapeHtml(autopsy.mechanism || "")}</p>
          ${Array.isArray(autopsy.chain) && autopsy.chain.length ? `
            <ol class="autopsy-chain">
              ${autopsy.chain.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}
            </ol>
          ` : ""}
        </div>
      ` : ""}
      <div class="debrief-grid">
        <div class="debrief-block danger">
          <div class="card-label">
            BEGINNER INSTINCT
          </div>

          <p class="card-text">
            ${escapeHtml(lesson.beginnerChoice || "--")}
          </p>
        </div>

        <div class="debrief-block success">
          <div class="card-label">
            EXPERIENCED MOVE
          </div>

          <p class="card-text">
            ${escapeHtml(lesson.smartChoice || "--")}
          </p>
        </div>
      </div>

      ${
        lesson.why
          ? `
        <div class="debrief-block accent">
          <div class="card-label">
            WHY IT MATTERS
          </div>

          <p class="card-text">
            ${escapeHtml(lesson.why)}
          </p>
        </div>
      `
          : ""
      }

      ${
        Array.isArray(lesson.tradeoffs) && lesson.tradeoffs.length
          ? `
        <div class="tradeoff-list">
          ${lesson.tradeoffs.map((item) => `
            <div class="tradeoff-item">${escapeHtml(item)}</div>
          `).join("")}
        </div>
      `
          : ""
      }
    </div>
  `;
}

// ─────────────────────────────────────────────
// RENDER HISTORY
// ─────────────────────────────────────────────

function renderHistory(data) {
  const history = data.history || [];
  const historyContainer = $("simHistory");

  if (!historyContainer) return;

  if (!history.length) {
    historyContainer.style.display = "none";
    return;
  }

  historyContainer.style.display = "block";

  historyContainer.innerHTML = `
    <div class="card">
      ${history
        .map(
          (h) => `
        <div style="margin-bottom:16px;">
          <div style="font-weight:700;">
            Month ${h.month}
          </div>

          <div>${h.choice}</div>
          <div style="color:var(--muted);">
            ${h.outcome}
          </div>
        </div>
      `
        )
        .join("")}
    </div>
  `;
}

// ─────────────────────────────────────────────
// RENDER CHARTS
// ─────────────────────────────────────────────

const MARKER_COLORS = {
  funding: "#facc15",
  crisis: "#f87171",
  growth: "#34d399",
  milestone: "#a78bfa",
};

const CRISIS_EVENT_TYPES = new Set([
  "competitor", "regulatory", "team", "governance", "product",
  "compliance_debt", "infra_debt", "leaky_growth", "salary_overhang",
]);

function journeyMarkers(entry) {
  const before = entry.before || {};
  const after = entry.after || {};
  const markers = [];
  if (Number(after.equityLeft) < Number(before.equityLeft)) {
    markers.push({ type: "funding", label: "Funding" });
  }
  if (entry.event && CRISIS_EVENT_TYPES.has(entry.event.type)) {
    markers.push({ type: "crisis", label: entry.event.title || "Crisis" });
  }
  const usersBefore = Number(before.users) || 0;
  const usersAfter = Number(after.users) || 0;
  if (usersAfter - usersBefore >= 10 && usersAfter >= usersBefore * 1.35) {
    markers.push({ type: "growth", label: "Growth spike" });
  }
  if (!(Number(before.revenue) > 0) && Number(after.revenue) > 0) {
    markers.push({ type: "milestone", label: "First revenue" });
  }
  return markers;
}

function chartEventMarkers(labels) {
  const byIndex = new Map();
  simJourney.forEach((entry) => {
    const index = labels.indexOf(entry.chartLabel);
    if (index < 0) return;
    const markers = journeyMarkers(entry);
    if (markers.length) byIndex.set(index, [...(byIndex.get(index) || []), ...markers]);
  });
  return byIndex;
}

const simMarkerPlugin = {
  id: "simMarkers",
  afterDatasetsDraw(chart) {
    const markers = chart.$simMarkers;
    if (!markers || !markers.size) return;
    const { ctx, chartArea, scales } = chart;
    ctx.save();
    markers.forEach((items, index) => {
      const x = scales.x.getPixelForValue(index);
      const types = [...new Set(items.map((item) => item.type))];
      ctx.strokeStyle = MARKER_COLORS[types[0]] || "#94a3b8";
      ctx.globalAlpha = 0.45;
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, chartArea.top + 8);
      ctx.lineTo(x, chartArea.bottom);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      types.forEach((type, i) => {
        ctx.fillStyle = MARKER_COLORS[type] || "#94a3b8";
        ctx.beginPath();
        ctx.arc(x + (i - (types.length - 1) / 2) * 11, chartArea.top + 4, 4, 0, Math.PI * 2);
        ctx.fill();
      });
    });
    ctx.restore();
  },
};

function renderCharts(data) {
  if (typeof Chart !== "function") return;

  const chartData = data.chartData || {};
  const labels = chartData.labels || [];
  const markers = chartEventMarkers(labels);

  const createChart = (instance, canvasId, label, values, color) => {
    const canvas = $(canvasId);
    if (!canvas) return null;
    const pointColors = labels.map((_, i) => (markers.has(i) ? MARKER_COLORS[markers.get(i)[0].type] : color));
    const pointRadius = labels.map((_, i) => (markers.has(i) ? 6 : 3));

    if (instance && instance.canvas === canvas) {
      instance.data.labels = [...labels];
      const dataset = instance.data.datasets[0];
      dataset.data = [...(values || [])];
      dataset.pointBackgroundColor = pointColors;
      dataset.pointRadius = pointRadius;
      instance.$simMarkers = markers;
      instance.update();
      return instance;
    }
    if (instance) instance.destroy();

    const ctx = canvas.getContext("2d");
    const gradient = ctx.createLinearGradient(0, 0, 0, 300);
    gradient.addColorStop(0, color.replace("1)", "0.2)"));
    gradient.addColorStop(1, color.replace("1)", "0)"));

    const chart = new Chart(ctx, {
      type: "line",
      plugins: [simMarkerPlugin],
      data: {
        labels: [...labels],
        datasets: [
          {
            label,
            data: [...(values || [])],
            borderColor: color,
            backgroundColor: gradient,
            fill: true,
            tension: 0.4,
            pointRadius,
            pointHoverRadius: 7,
            pointBackgroundColor: pointColors,
            pointBorderColor: "#fff",
            borderWidth: 2.5,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        devicePixelRatio: Math.max(2, window.devicePixelRatio || 1),
        layout: { padding: { top: 8 } },
        animation: { duration: 900, easing: "easeOutQuart" },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: "rgba(5,10,22,0.96)",
            borderColor: "rgba(125,211,252,0.34)",
            borderWidth: 1,
            titleColor: "#eef2ff",
            bodyColor: "#aab7d2",
            displayColors: false,
            callbacks: {
              afterBody: (items) => {
                const found = items.length ? chart.$simMarkers?.get(items[0].dataIndex) : null;
                return found ? found.map((item) => `* ${item.label}`) : [];
              },
            },
          },
        },
        scales: {
          x: {
            grid: { color: "rgba(255,255,255,0.055)" },
            ticks: { color: "#8ea0c2", font: { family: "DM Mono", size: 10 } },
          },
          y: {
            grid: { color: "rgba(255,255,255,0.07)" },
            ticks: { color: "#8ea0c2", font: { family: "DM Mono", size: 10 } },
            beginAtZero: true,
          },
        },
      },
    });
    chart.$simMarkers = markers;
    return chart;
  };

  usersChartInst = createChart(usersChartInst, "usersChart", "Users", chartData.users, "rgba(79,142,255,1)");
  revenueChartInst = createChart(revenueChartInst, "revenueChart", "Revenue", chartData.revenue, "rgba(250,204,21,1)");
  runwayChartInst = createChart(runwayChartInst, "runwayChart", "Runway", chartData.runway, "rgba(125,211,252,1)");
  equityChartInst = createChart(
    equityChartInst,
    "equityChart",
    "Equity",
    chartData.equity || chartData.equityLeft || chartData.health,
    "rgba(167,139,250,1)"
  );
}

function simGrade(data) {
  const v = data.visible || {};
  const scores = data.finalReport?.scores || {};
  const first = simJourney[0]?.before || {};
  let score =
    0.3 * Number(v.survivalProbability || 0) +
    0.2 * Number(v.healthScore || 0) +
    0.15 * Number(scores.clarity || 0) +
    0.15 * Number(scores.fundraisingReadiness || 0) +
    0.2 * Number(scores.operatingDiscipline || 0);
  if (Number(first.users) > 0 && Number(v.users) >= Number(first.users) * 3) score += 5;
  if (Number(v.revenue) > 0) score += 3;
  const failed = isEnded(data) && data.status !== "completed";
  if (failed) score = Math.min(score, 42);
  score = Math.round(clamp(score));
  const letter = score >= 80 ? "A" : score >= 68 ? "B" : score >= 55 ? "C" : score >= 40 ? "D" : "F";
  const verdict = failed
    ? "The company shut down before the end of the run."
    : {
        A: "Investor-ready operator. You balanced growth, runway, and trust.",
        B: "Solid run. A few decisions cost you momentum or runway.",
        C: "You survived, but the company is fragile.",
        D: "Survival mode. Runway and proof are both thin.",
        F: "The fundamentals broke down.",
      }[letter];
  return { score, letter, verdict, failed };
}

function experiencedFounderMoves(data) {
  const v = data.visible || {};
  const autopsy = data.failureAutopsy || data.finalReport?.autopsy;
  const moves = simJourney
    .filter((entry) => entry.recommended && entry.answer && entry.recommended.id !== entry.answer.id)
    .slice(0, 5)
    .map((entry) => ({
      month: entry.month,
      text: `You chose "${entry.answer.label}". An experienced founder would likely pick "${entry.recommended.label}"${entry.recommended.why ? `: ${entry.recommended.why.charAt(0).toLowerCase()}${entry.recommended.why.slice(1)}` : "."}`,
    }));
  (autopsy?.lessons || []).forEach((tip) => moves.push({ text: tip }));
  if (Number(v.retention) < 30) {
    moves.push({ text: "Fix retention before more acquisition. A leaky bucket makes every marketing dollar look productive and then disappear." });
  }
  if (Number(v.technicalDebt) > 70 || Number(data.hidden?.productQuality) < 25) {
    moves.push({ text: "Schedule a reliability/debt week. Shipping on a broken substrate is how stress and churn explode together." });
  }
  if (Number(v.runwayMonths) < 4 && !v.runwayCapped) {
    moves.push({ text: "Cut burn earlier to keep at least 6 months of runway, so you are never fundraising from a position of panic." });
  }
  if (Number(v.dilution) > 25) {
    moves.push({ text: "Raise smaller rounds later, once traction is stronger, to give away less of the company." });
  }
  if (Number(v.investorInterest) < 40) {
    moves.push({ text: "Collect hard proof (paid pilots, retention cohorts) before pitching, so investors see evidence instead of promises." });
  }
  if (Number(v.founderStress) > 70) {
    moves.push({ text: "Hire or delegate sooner. Founder burnout can kill the company while cash is still left in the account." });
  }
  if (data.status === "dead_burnout" && Number(v.cash) > 0) {
    moves.push({ text: "Remember: cash remaining does not equal founder capacity. Treat stress ≥70 as a board-level risk." });
  }
  // Deduplicate by text while keeping order.
  const seen = new Set();
  const unique = [];
  moves.forEach((m) => {
    if (!m?.text || seen.has(m.text)) return;
    seen.add(m.text);
    unique.push(m);
  });
  if (!unique.length) {
    unique.push({ text: "Your choices matched what an experienced founder would do. Next step: run it again with less cash to test your discipline." });
  }
  return unique.slice(0, 8);
}

function formatDelta(value, kind) {
  const n = Number(value) || 0;
  const sign = n > 0 ? "+" : n < 0 ? "−" : "±";
  const abs = Math.abs(n);
  if (kind === "money") return `${sign}$${Math.round(abs).toLocaleString()}`;
  if (kind === "months") return `${sign}${abs.toFixed(1)} mo`;
  if (kind === "points") return `${sign}${Math.round(abs * 10) / 10}`;
  return `${sign}${Math.round(abs).toLocaleString()}`;
}

function renderFinalReport(data) {
  const report = data.finalReport;
  let container = $("finalReport");
  if (!container) {
    container = document.createElement("div");
    container.id = "finalReport";
    container.style.marginTop = "32px";
    $("simHistory")?.after(container);
  }
  if (!report) {
    container.style.display = "none";
    return;
  }
  container.style.display = "block";
  const scores = report.scores || {};
  const grade = simGrade(data);
  const v = data.visible || {};
  const moves = experiencedFounderMoves(data);
  container.innerHTML = `
    <div class="section-eyebrow" style="margin-bottom:16px;">// FINAL FOUNDER REPORT</div>
    <section class="debrief-card final-report">
      <div class="report-hero">
        <div class="grade-badge grade-${grade.letter.toLowerCase()}">
          <strong>${grade.letter}</strong>
          <span>${grade.score}/100</span>
        </div>
        <div class="report-hero-text">
          <div class="card-label primary-label">${escapeHtml(report.title || "Simulation Report")}</div>
          <h3>${escapeHtml(grade.verdict)}</h3>
          <p class="card-text">${escapeHtml(data.summary || report.summary || "")}</p>
        </div>
        <button id="simPdfBtn" class="sim-btn sim-pdf-btn" type="button">Download PDF</button>
      </div>
      ${report.autopsy ? `
        <div class="autopsy-banner in-report">
          <div class="card-label">${escapeHtml(report.autopsy.title || "Failure autopsy")}</div>
          <h4>${escapeHtml(report.autopsy.headline || "")}</h4>
          <p>${escapeHtml(report.autopsy.mechanism || "")}</p>
          ${Array.isArray(report.autopsy.chain) ? `
            <ol class="autopsy-chain">
              ${report.autopsy.chain.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}
            </ol>
          ` : ""}
        </div>
      ` : ""}
      <div class="report-final-stats">
        <div><span>Cash</span><strong>${formatMoney(v.cash)}</strong></div>
        <div><span>Users</span><strong>${Math.round(Number(v.users) || 0).toLocaleString()}</strong></div>
        <div><span>Revenue / mo</span><strong>${formatMoney(v.revenue)}</strong></div>
        <div><span>Runway</span><strong>${escapeHtml(v.runwayMonths ?? 0)}${v.runwayCapped ? "+" : ""} mo</strong></div>
        <div><span>Equity kept</span><strong>${escapeHtml(v.equityLeft ?? 100)}%</strong></div>
      </div>
      <div class="report-scores">
        <div><span>Clarity</span><strong>${escapeHtml(scores.clarity ?? "--")}/100</strong></div>
        <div><span>Fundraising</span><strong>${escapeHtml(scores.fundraisingReadiness ?? "--")}/100</strong></div>
        <div><span>Discipline</span><strong>${escapeHtml(scores.operatingDiscipline ?? "--")}/100</strong></div>
        <div><span>Survival odds</span><strong>${escapeHtml(v.survivalProbability ?? "--")}%</strong></div>
      </div>
      ${simJourney.length ? `
        <h4 class="report-subhead">Decision timeline</h4>
        <ol class="report-timeline">
          ${simJourney.map((entry) => {
            const markers = journeyMarkers(entry);
            const d = entry.after && entry.before ? {
              users: Number(entry.after.users) - Number(entry.before.users),
              cash: Number(entry.after.cash) - Number(entry.before.cash),
            } : null;
            return `
              <li>
                <span class="rt-month">M${escapeHtml(entry.month)}</span>
                <div>
                  <strong>${escapeHtml(entry.answer?.label || entry.choiceLabel || "Operating budget")}</strong>
                  <p>${escapeHtml(entry.event?.title ? `${entry.event.title}. ` : "")}Spent ${formatMoney(entry.spend)}${d ? ` · users ${formatDelta(d.users)} · cash ${formatDelta(d.cash, "money")}` : ""}</p>
                  ${markers.map((m) => `<em class="rt-tag is-${m.type}">${escapeHtml(m.label)}</em>`).join("")}
                </div>
              </li>`;
          }).join("")}
        </ol>
      ` : ""}
      <h4 class="report-subhead">What an experienced founder would have done</h4>
      <ul class="report-moves">
        ${moves.map((m) => `<li>${m.month ? `<span>Month ${escapeHtml(m.month)}</span>` : ""}${escapeHtml(m.text)}</li>`).join("")}
      </ul>
      <div class="report-grid">
        <div>
          <h4>Skills to learn next</h4>
          ${(report.skillsToLearn || []).map((item) => `<p>${escapeHtml(item)}</p>`).join("") || "<p>Keep practising: run a tougher scenario.</p>"}
        </div>
        <div>
          <h4>Learning platform modules</h4>
          ${(report.learningModules || []).map((item) => `<p>${escapeHtml(item)}</p>`).join("")}
        </div>
        <div>
          <h4>Companies to analyze</h4>
          ${(report.companiesToAnalyze || []).map((item) => `<p>${escapeHtml(item)}</p>`).join("")}
        </div>
      </div>
    </section>
  `;
  $("simPdfBtn")?.addEventListener("click", () => {
    try {
      downloadSimReport();
    } catch (err) {
      console.error(err);
      window.print();
    }
  });
}

function pdfSafe(value) {
  return String(value ?? "")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, "-")
    .replace(/\u00b7/g, "|")
    .replace(/\u00b1/g, "+/-")
    .replace(/\u2026/g, "...")
    .replace(/[^\x20-\x7E]/g, "");
}

function downloadSimReport() {
  const data = currentSimState;
  const report = data?.finalReport;
  const jsPDF = window.jspdf?.jsPDF;
  if (!report) return;
  if (!jsPDF) {
    window.print();
    return;
  }
  const grade = simGrade(data);
  const v = data.visible || {};
  const scores = report.scores || {};
  const startup = data.startup || {};
  const sector = data.modelState?.sector || startup.industry || "Startup";

  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const M = 48;
  const W = pageW - M * 2;
  let y = M;
  const ensure = (h) => {
    if (y + h > pageH - M) {
      doc.addPage();
      y = M;
    }
  };
  const text = (value, { size = 10, color = [40, 44, 60], bold = false, indent = 0, gap = 4 } = {}) => {
    const str = pdfSafe(value);
    if (!str) return;
    doc.setFont("helvetica", bold ? "bold" : "normal");
    doc.setFontSize(size);
    doc.setTextColor(...color);
    const lh = size * 1.35;
    for (const line of doc.splitTextToSize(str, W - indent)) {
      ensure(lh);
      doc.text(line, M + indent, y + size);
      y += lh;
    }
    y += gap;
  };
  const heading = (value) => {
    ensure(80);
    y += 10;
    doc.setDrawColor(79, 142, 255);
    doc.setLineWidth(1.2);
    doc.line(M, y, M + 24, y);
    y += 8;
    text(value.toUpperCase(), { size: 10, bold: true, color: [79, 110, 220], gap: 6 });
  };
  const bullets = (items) => {
    items.map(pdfSafe).filter(Boolean).forEach((item) => {
      ensure(14);
      doc.setFillColor(79, 142, 255);
      doc.circle(M + 4, y + 6.5, 1.8, "F");
      text(item, { indent: 14, gap: 3 });
    });
  };

  doc.setFillColor(11, 16, 32);
  doc.rect(0, 0, pageW, 120, "F");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  doc.setTextColor(150, 160, 190);
  doc.text("STARTUP SANDBOX  |  FOUNDER SIMULATION REPORT", M, 36);
  doc.setFontSize(18);
  doc.setTextColor(238, 242, 255);
  doc.text(doc.splitTextToSize(pdfSafe(startup.idea || report.title), W - 110).slice(0, 2), M, 62);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.setTextColor(170, 183, 210);
  doc.text(pdfSafe(`${sector}  |  ${simJourney.length || report.historyCount || 0} months played  |  ${new Date().toLocaleDateString()}`), M, 104);
  const gradeColors = { A: [52, 211, 153], B: [79, 142, 255], C: [250, 204, 21], D: [249, 115, 22], F: [248, 113, 113] };
  doc.setFillColor(...(gradeColors[grade.letter] || [79, 142, 255]));
  doc.roundedRect(pageW - M - 72, 30, 72, 72, 10, 10, "F");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(34);
  doc.setTextColor(11, 16, 32);
  doc.text(grade.letter, pageW - M - 36, 74, { align: "center" });
  doc.setFontSize(9);
  doc.text(`${grade.score}/100`, pageW - M - 36, 92, { align: "center" });
  y = 144;

  text(grade.verdict, { size: 13, bold: true, gap: 6 });
  text(data.summary || report.summary, { gap: 8 });

  heading("Final metrics");
  bullets([
    `Cash: ${formatMoney(v.cash)}`,
    `Users: ${Math.round(Number(v.users) || 0).toLocaleString()}`,
    `Revenue per month: ${formatMoney(v.revenue)}`,
    `Runway: ${v.runwayMonths ?? 0}${v.runwayCapped ? "+" : ""} months`,
    `Equity kept: ${v.equityLeft ?? 100}%`,
    `Clarity ${scores.clarity ?? "--"}/100, fundraising readiness ${scores.fundraisingReadiness ?? "--"}/100, operating discipline ${scores.operatingDiscipline ?? "--"}/100, survival odds ${v.survivalProbability ?? "--"}%`,
  ]);

  if (simJourney.length) {
    heading("Decision timeline");
    simJourney.forEach((entry) => {
      const markers = journeyMarkers(entry).map((m) => m.label);
      const users = Number(entry.after?.users) - Number(entry.before?.users);
      const cash = Number(entry.after?.cash) - Number(entry.before?.cash);
      text(`Month ${entry.month}: ${entry.answer?.label || "Operating budget"}`, { bold: true, gap: 1 });
      text(
        `${entry.event?.title ? `${entry.event.title}. ` : ""}Spent ${formatMoney(entry.spend)}; users ${formatDelta(users)}, cash ${formatDelta(cash, "money")}${markers.length ? `. Markers: ${markers.join(", ")}` : ""}`,
        { indent: 12, color: [90, 98, 120], gap: 5 }
      );
    });
  }

  heading("What an experienced founder would have done");
  bullets(experiencedFounderMoves(data).map((m) => (m.month ? `Month ${m.month}: ${m.text}` : m.text)));

  if ((report.skillsToLearn || []).length) {
    heading("Skills to learn next");
    bullets(report.skillsToLearn);
  }
  if ((report.learningModules || []).length) {
    heading("Learning platform modules");
    bullets(report.learningModules);
  }
  if ((report.companiesToAnalyze || []).length) {
    heading("Companies to analyze");
    bullets(report.companiesToAnalyze);
  }

  const pages = doc.internal.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(150, 156, 175);
    doc.text("Generated by Startup Sandbox founder simulator", M, pageH - 24);
    doc.text(`${i} / ${pages}`, pageW - M, pageH - 24, { align: "right" });
  }
  const slug = String(startup.idea || "simulation").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "simulation";
  doc.save(`simulation-report-${slug}.pdf`);
}

// ─────────────────────────────────────────────
// GAME HUD + MONTH REVEAL
// ─────────────────────────────────────────────

const HUD_ICONS = {
  cash: '<path d="M12 3v18M16.5 7.5c0-1.7-2-3-4.5-3s-4.5 1.3-4.5 3 2 2.6 4.5 3 4.5 1.3 4.5 3-2 3-4.5 3-4.5-1.3-4.5-3"/>',
  runwayMonths: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M9 2h6"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.5 3.3-5.5 6.5-5.5s5.7 2 6.5 5.5M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14.8c1.8.7 3 2.5 3.5 5.2"/>',
  revenue: '<path d="M3 17l6-6 4 4 8-8M15 7h6v6"/>',
  healthScore: '<path d="M3 12h4l2-5 4 10 2-5h6"/>',
};

const HUD_STATS = [
  { key: "cash", label: "Cash", format: (n) => formatMoney(n) },
  { key: "runwayMonths", label: "Runway", format: (n, v) => `${n.toFixed(1)}${v.runwayCapped ? "+" : ""} mo` },
  { key: "users", label: "Users", format: (n) => Math.round(n).toLocaleString() },
  { key: "revenue", label: "Revenue / mo", format: (n) => formatMoney(n) },
  { key: "healthScore", label: "Health", format: (n) => `${Math.round(n)}/100` },
];

function hudIcon(key) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${HUD_ICONS[key] || ""}</svg>`;
}

function animateNumber(el, from, to, format) {
  const start = performance.now();
  const duration = 800;
  const step = (now) => {
    const t = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - t, 3);
    el.textContent = format(from + (to - from) * eased);
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function renderHud(data) {
  const hud = $("simHud");
  if (!hud) return;
  const v = data.visible || {};
  const startup = data.startup || {};
  const maxMonths = Number(data.maxMonths || startup.simulationMonths || 24);
  const month = Number(data.round?.month || data.modelState?.current_month || 1);
  const ended = isEnded(data);
  const played = ended ? maxMonths : Math.max(0, month - 1);
  const progress = ended && data.status === "completed" ? 100 : Math.round((Math.min(played, maxMonths) / maxMonths) * 100);
  const monthLabel = ended
    ? data.status === "completed" ? "Run complete" : "Startup shut down"
    : `Month ${month} / ${maxMonths}`;
  const sector = data.modelState?.sector || startup.industry || "Startup";
  const ideaShort = String(startup.idea || "").slice(0, 80) + (String(startup.idea || "").length > 80 ? "…" : "");

  hud.innerHTML = `
    <div class="hud-head">
      <div class="hud-title">
        <span class="hud-sector">${escapeHtml(sector)}</span>
        <strong title="${escapeHtml(startup.idea || "")}">${escapeHtml(ideaShort)}</strong>
      </div>
      <div class="hud-progress ${ended && data.status !== "completed" ? "is-dead" : ""}">
        <span>${escapeHtml(monthLabel)}</span>
        <div class="hud-bar"><i style="width:${progress}%"></i></div>
      </div>
      <button id="hudEditSetup" class="hud-edit" type="button">Edit setup</button>
    </div>
    <div class="hud-stats">
      ${HUD_STATS.map((stat) => `
        <div class="hud-stat" data-hud-key="${stat.key}">
          <i class="hud-icon">${hudIcon(stat.key)}</i>
          <div>
            <span>${stat.label}</span>
            <strong></strong>
          </div>
        </div>`).join("")}
    </div>
    <div id="hudStatus" class="hud-status"></div>
  `;

  HUD_STATS.forEach((stat) => {
    const card = hud.querySelector(`[data-hud-key="${stat.key}"]`);
    const el = card?.querySelector("strong");
    if (!el) return;
    const to = Number(v[stat.key]) || 0;
    const from = hudValues[stat.key];
    const format = (n) => stat.format(n, v);
    if (typeof from === "number" && from !== to) {
      card.classList.add(to > from ? "is-up" : "is-down");
      animateNumber(el, from, to, format);
    } else {
      el.textContent = format(to);
    }
    hudValues[stat.key] = to;
  });

  $("hudEditSetup")?.addEventListener("click", () => {
    const page = document.querySelector(".sim-page");
    page?.classList.toggle("show-setup");
    if (page?.classList.contains("show-setup")) {
      page.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  });
}

function closeMonthReveal() {
  const modal = $("monthReveal");
  if (!modal || modal.hidden) return;
  modal.hidden = true;
  document.body.classList.remove("reveal-open");
  if (!currentSimState) return;
  if (isEnded(currentSimState)) {
    $("finalReport")?.scrollIntoView({ behavior: "smooth", block: "start" });
  } else {
    renderCountdown(currentSimState);
    $("simChoices")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

function showMonthReveal(entry, data) {
  const modal = $("monthReveal");
  if (!modal) return;
  const before = entry.before || {};
  const after = entry.after || {};
  const deltas = [
    { label: "Users", value: Number(after.users) - Number(before.users) },
    { label: "Revenue / mo", value: Number(after.revenue) - Number(before.revenue), kind: "money" },
    { label: "Cash", value: Number(after.cash) - Number(before.cash), kind: "money" },
    { label: "Runway", value: Number(after.runwayMonths) - Number(before.runwayMonths), kind: "months" },
    { label: "Health", value: Number(after.healthScore) - Number(before.healthScore), kind: "points" },
    { label: "Investor interest", value: Number(after.investorInterest) - Number(before.investorInterest), kind: "points" },
  ];
  const markers = journeyMarkers(entry);
  const ended = isEnded(data);
  const dead = ended && data.status !== "completed";
  const events = [];
  if (entry.event?.title) events.push({ title: entry.event.title, text: entry.event.message || "" });
  (data.dueConsequences || []).forEach((item) => {
    if (item && (item.title || item.message)) events.push({ title: item.title || "Consequence", text: item.message || "" });
  });
  if (data.actorNote) events.push({ title: "Deal update", text: data.actorNote });
  (data.officeFloor || [])
    .filter((item) => item && ["Investor", "News", "Market", "Stress", "Finance"].includes(item.engine))
    .slice(0, 4)
    .forEach((item) => {
      events.push({ title: item.title || item.engine, text: item.body || "" });
    });
  if (data.pnl?.lesson) {
    events.unshift({ title: "True cost stack", text: data.pnl.lesson });
  }
  const tradeoffs = (data.lesson?.tradeoffs || []).filter(Boolean).slice(0, 2);
  const nextMonth = Number(data.round?.month || entry.month + 1);

  modal.innerHTML = `
    <div class="reveal-backdrop" data-close-reveal></div>
    <div class="reveal-card ${dead ? "is-dead" : ""}">
      <div class="reveal-kicker">${dead ? "Game over" : `Month ${escapeHtml(entry.month)} results`}</div>
      <h3 id="monthRevealTitle">${escapeHtml(dead ? data.round?.title || "Startup shut down" : entry.answer?.label || "Month resolved")}</h3>
      ${markers.length ? `<div class="reveal-tags">${markers.map((m) => `<em class="rt-tag is-${m.type}">${escapeHtml(m.label)}</em>`).join("")}</div>` : ""}
      <div class="reveal-deltas">
        ${deltas.map((d, i) => `
          <div class="reveal-delta ${d.value > 0 ? "is-up" : d.value < 0 ? "is-down" : ""}" style="animation-delay:${i * 70}ms">
            <span>${escapeHtml(d.label)}</span>
            <strong>${escapeHtml(formatDelta(d.value, d.kind))}</strong>
          </div>`).join("")}
      </div>
      ${events.map((e) => `
        <div class="reveal-event">
          <strong>${escapeHtml(e.title)}</strong>
          <p>${escapeHtml(e.text)}</p>
        </div>`).join("")}
      ${tradeoffs.length ? `<ul class="reveal-notes">${tradeoffs.map((t) => `<li>${escapeHtml(t)}</li>`).join("")}</ul>` : ""}
      <button class="sim-btn reveal-continue" type="button" data-close-reveal>
        ${ended ? "See final report" : `Continue to Month ${escapeHtml(nextMonth)}`}
      </button>
    </div>
  `;
  modal.hidden = false;
  document.body.classList.add("reveal-open");
  modal.querySelectorAll("[data-close-reveal]").forEach((el) => el.addEventListener("click", closeMonthReveal));
  modal.querySelector(".reveal-continue")?.focus();
}

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeMonthReveal();
});

// ─────────────────────────────────────────────
// DASHBOARD: WORLD CANVAS, VITALS, BUDGET MIX
// ─────────────────────────────────────────────

function renderWorld(data) {
  const world = window.SimWorld;
  const canvas = $("simWorld");
  if (!world || !canvas) return;
  world.mount(canvas);
  world.onSelect = (key) => {
    const range = document.querySelector(`.budget-range[data-budget-key="${key}"]`);
    const row = range?.closest(".budget-row");
    if (!row) return;
    row.scrollIntoView({ behavior: "smooth", block: "center" });
    row.classList.remove("is-flash");
    void row.offsetWidth;
    row.classList.add("is-flash");
    range.focus({ preventScroll: true });
  };
  world.update({
    categories: data.operatingBudget?.categories || [],
    visible: data.visible || {},
    teamSize: data.visible?.teamSize || data.founder?.teamSize,
    ended: isEnded(data),
    dead: isEnded(data) && data.status !== "completed",
  });
}

function renderVitals(data) {
  const panel = $("simVitals");
  if (!panel) return;
  const v = data.visible || {};
  const rows = [
    { label: "Survival odds", value: v.survivalProbability, suffix: "%" },
    { label: "Investor interest", value: v.investorInterest },
    { label: "Retention", value: v.retention, suffix: "%" },
    { label: "Team morale", value: v.morale },
    { label: "Founder stress", value: v.founderStress, bad: true },
    { label: "Tech debt", value: v.technicalDebt, bad: true },
    { label: "Risk", value: v.riskScore, bad: true },
  ];
  panel.innerHTML = `
    <div class="dash-panel-head"><span>Company vitals</span></div>
    <div class="vital-list">
      ${rows.map((row) => {
        const n = clamp(row.value);
        const level = row.bad ? (n > 65 ? "is-bad" : n > 40 ? "is-warn" : "is-good") : (n < 35 ? "is-bad" : n < 55 ? "is-warn" : "is-good");
        return `
          <div class="vital-row ${level}">
            <div class="vital-top"><span>${escapeHtml(row.label)}</span><strong>${row.value == null ? "--" : `${Math.round(n)}${row.suffix || ""}`}</strong></div>
            <div class="vital-bar"><i style="width:${n}%"></i></div>
          </div>`;
      }).join("")}
    </div>
  `;
}

function renderBudgetMix(categories = [], allocation = null, data = null) {
  const panel = $("simBudgetMix");
  if (!panel) return;
  const pnl = data?.pnl;
  const capital = data?.capitalReality;
  if (!categories.length && !pnl) {
    panel.style.display = "none";
    return;
  }
  panel.style.display = "block";
  const amounts = (categories || []).map((c) => ({
    key: c.key,
    label: c.label,
    amount: Number(allocation ? allocation[c.key] : c.amount) || 0,
  }));
  const total = amounts.reduce((sum, c) => sum + c.amount, 0);
  const lines = pnl?.lines || [];
  const terms = (pnl?.terms || []).slice(0, 4);
  panel.innerHTML = `
    <div class="dash-panel-head">
      <span>True cost stack</span>
      <small>${pnl ? `Net ${formatMoney(pnl.totals?.net || 0)}` : `${formatMoney(total)} OpEx`}</small>
    </div>
    <p class="pnl-kicker">${escapeHtml(pnl?.headline || "Profit is not selling price − cost price")}</p>
    ${capital?.severity && capital.severity !== "ok" ? `
      <div class="pnl-alert is-${escapeHtml(capital.severity)}">
        <strong>Undercapitalized</strong>
        <p>${escapeHtml(capital.message || "")}</p>
      </div>
    ` : ""}
    ${lines.length ? `
      <div class="pnl-stack">
        ${lines.map((line) => `
          <div class="pnl-line is-${escapeHtml(line.kind || "out")}" title="${escapeHtml(line.teach || "")}">
            <span>${escapeHtml(line.label)}</span>
            <strong>${formatMoney(line.amount)}</strong>
          </div>
        `).join("")}
      </div>
    ` : ""}
    <div class="mix-caption">Discretionary OpEx mix (your budget sliders)</div>
    <div class="mix-list">
      ${amounts.map((c) => {
        const pct = total ? Math.round((c.amount / total) * 100) : 0;
        return `
          <div class="mix-row">
            <span>${escapeHtml(c.label)}</span>
            <div class="mix-bar"><i style="width:${pct}%"></i></div>
            <strong>${pct}%</strong>
          </div>`;
      }).join("")}
    </div>
    ${terms.length ? `
      <div class="pnl-terms">
        ${terms.map((item) => `
          <div><strong>${escapeHtml(item.term)}</strong><span>${escapeHtml(item.meaning)}</span></div>
        `).join("")}
      </div>
    ` : ""}
  `;
}

// ─────────────────────────────────────────────
// RENDER HIDDEN METRICS
// ─────────────────────────────────────────────

function renderHiddenMetrics(data) {
  const visible = data.visible || {};
  const hiddenBar = $("simVisibleStats");

  if (!hiddenBar) return;

  if ($("simHud")) {
    hiddenBar.style.display = "none";
    return;
  }
  hiddenBar.style.display = "block";

  const stats = [
    {
      label: "Cash",
      val: formatMoney(visible.cash),
    },

    {
      label: "Users",
      val: Math.round(
        Number(visible.users) || 0
      ).toLocaleString(),
    },

    {
      label: "Revenue",
      val: formatMoney(visible.revenue),
    },

    {
      label: "Runway",
      val: `${visible.runwayMonths || 0}${visible.runwayCapped ? "+" : ""} mo`,
    },
  ];

  hiddenBar.innerHTML = `
    <div class="ops-strip">
      ${stats
        .map(
          (s) => `
        <div class="ops-pill">
          <span>${escapeHtml(s.label)}</span>
          <strong>${escapeHtml(s.val)}</strong>
        </div>
      `
        )
        .join("")}
    </div>
  `;
}

// ─────────────────────────────────────────────
// MAIN RENDER
// ─────────────────────────────────────────────

function renderSim(data) {
  const results = $("simResults");
  const cta = $("simCta");
  const summary = $("simSummaryText");

  if (results) results.style.display = "block";
  if (cta) cta.style.display = "none";
  document.querySelector(".sim-page")?.classList.add("is-running");

  if (summary) {
    summary.textContent = data.summary || data.patternMatch || "";
  }

  renderHud(data);
  renderWorld(data);
  renderVitals(data);
  renderBudgetMix(data.operatingBudget?.categories || [], null, data);
  renderMetrics(data);
  renderHiddenMetrics(data);
  renderAgentNotification(data);
  renderWorldPanel(data);
  renderTimeline(data);
  renderChoices(data);
  renderLesson(data);
  renderHistory(data);
  renderFinalReport(data);
  renderCharts(data);
  renderFounderLog(data);
}

function renderFounderLog(data) {
  const log = $("founderLog");
  if (!log) return;
  const meta = $("officeFeedMeta");
  const feed = Array.isArray(data.officeFloor) ? data.officeFloor : [];
  const ripple = data.officeRipple || {};
  const rippleBits = Object.entries(ripple)
    .filter(([, value]) => Number(value))
    .slice(0, 3)
    .map(([key, value]) => `${key.replace(/_/g, " ")} ${Number(value) > 0 ? "+" : ""}${Number(value).toFixed(1)}`);
  if (meta) {
    meta.textContent = feed.length
      ? `${feed.length} interactions · ${rippleBits.join(" · ") || "moods shifting"}`
      : "Engines idle";
  }
  if (!feed.length) {
    const visible = data.visible || {};
    log.innerHTML = `
      <div class="office-empty">
        <strong>Office is quiet</strong>
        <p>Submit a month to wake investors, news, product standup, and culture.</p>
        <small>Investor interest ${escapeHtml(visible.investorInterest ?? "--")}/100 · Stress ${escapeHtml(visible.founderStress ?? "--")}/100</small>
      </div>
    `;
    return;
  }
  log.innerHTML = feed.map((item, index) => {
    const tone = escapeHtml(item.tone || "neutral");
    const engine = escapeHtml(item.engine || "Ops");
    const channel = escapeHtml(item.channel || "ops");
    const reacts = item.reactsTo
      ? `<em class="office-reacts">reacts to earlier ${escapeHtml(String(item.reactsTo).split("-")[0])} signal</em>`
      : "";
    return `
      <article class="office-item tone-${tone}" style="animation-delay:${Math.min(index, 8) * 55}ms">
        <div class="office-rail">
          <span class="office-time">${escapeHtml(item.timeLabel || "--:--")}</span>
          <span class="office-engine">${engine}</span>
        </div>
        <div class="office-body">
          <div class="office-top">
            <strong>${escapeHtml(item.title || "Update")}</strong>
            <span>${escapeHtml(item.from || "Ops")} · ${channel}</span>
          </div>
          <p>${escapeHtml(item.body || "")}</p>
          <div class="office-foot">
            ${item.tag ? `<small>${escapeHtml(item.tag)}</small>` : ""}
            ${item.effectHint ? `<small class="office-effect">${escapeHtml(item.effectHint)}</small>` : ""}
            ${reacts}
          </div>
        </div>
      </article>
    `;
  }).join("");
}

// ─────────────────────────────────────────────
// ADVANCE SIMULATION
// ─────────────────────────────────────────────

async function advanceSimulation(allocation, strategicAnswer, actorDecision = null) {
  if (!currentSimState) return;
  const prev = currentSimState;
  const submitBtn = $("submitBudgetBtn");
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = "Running month…";
  }
  setStatus("Processing decision...");

  try {
    const res = await fetch(apiUrl("/api/simulate/decision"), {
      method: "POST",

      headers: {
        "Content-Type": "application/json",
      },

      body: JSON.stringify({
        state: currentSimState,
        allocation,
        strategicAnswer,
        actorDecision,
      }),
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      throw new Error(
        data?.error || `Decision failed`
      );
    }

    const options = prev.strategicQuestion?.options || [];
    const answer = options.find((option) => option.id === strategicAnswer) || null;
    const recommended = [...options].sort((a, b) => scoreEffects(b.effects) - scoreEffects(a.effects))[0] || null;
    const entry = {
      month: Number(prev.round?.month || simJourney.length + 1),
      answer: answer && { id: answer.id, label: answer.label },
      recommended: recommended && { id: recommended.id, label: recommended.label, why: recommended.description || recommended.why || "" },
      spend: Object.values(allocation || {}).reduce((sum, value) => sum + (Number(value) || 0), 0),
      before: prev.visible || {},
      after: data.visible || {},
      event: data.marketEvent || null,
      chartLabel: (data.chartData?.labels || []).at(-1),
    };
    simJourney.push(entry);

    currentSimState = data;
    selectedActorDecision = null;

    renderSim(data);
    const markers = journeyMarkers(entry);
    if (isEnded(data) && data.status !== "completed") {
      window.SimWorld?.pulse("crisis", "Startup shut down");
    } else if (markers.length) {
      window.SimWorld?.pulse(markers[0].type, markers.map((m) => m.label).join(" + "));
    } else {
      window.SimWorld?.pulse("growth", `Month ${entry.month} resolved`);
    }
    showMonthReveal(entry, data);

    setStatus(
      `Decision applied — Month ${
        data.round?.month || "?"
      }`
    );
  } catch (err) {
    console.error(err);
    setStatus(`Error: ${err.message}`);
    if (submitBtn && submitBtn.isConnected) {
      submitBtn.disabled = false;
      submitBtn.textContent = "Run This Month";
    }
  }
}

// ─────────────────────────────────────────────
// RUN SIMULATION
// ─────────────────────────────────────────────

async function runSimulation() {
  const idea = $("idea")?.value.trim();

  if (!idea) {
    setStatus("Enter startup idea first.");
    return;
  }

  const founder = collectFounder();
  const startup = collectStartup();

  try {
    setStatus("Running simulation...");

    if (ui.simBtn) {
      ui.simBtn.disabled = true;
    }

    const res = await fetch(apiUrl("/api/simulate"), {
      method: "POST",

      headers: {
        "Content-Type": "application/json",
      },

      body: JSON.stringify({
        founder,
        startup,
      }),
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      throw new Error(
        data?.error ||
          `Simulation failed: ${res.status}`
      );
    }

    currentSimState = data;
    selectedActorDecision = null;
    simJourney = [];
    hudValues = {};
    document.querySelector(".sim-page")?.classList.remove("show-setup");

    renderSim(data);

    const mlHint = data.ml?.modelType
      ? ` ML decision model online (${data.ml.trainedRows || "?"} rows).`
      : "";
    setStatus(
      `Simulation started — make your first decision.${mlHint}`
    );

    $("simResults").scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
  } catch (err) {
    console.error(err);
    setStatus(`Error: ${err.message}`);
  } finally {
    if (ui.simBtn) {
      ui.simBtn.disabled = false;
    }
  }
}

// ─────────────────────────────────────────────
// EVENTS
// ─────────────────────────────────────────────

if (ui.simBtn) {
  ui.simBtn.addEventListener(
    "click",
    startSimulation
  );
}

// ─────────────────────────────────────────────
// PRESETS + CUSTOMER TYPE DETECTION
// ─────────────────────────────────────────────

const SIM_PRESETS = {
  meal: {
    idea: "AI meal planning app for busy parents that builds a weekly menu and grocery list, then orders it in one tap.",
    industry: "Food tech", customerType: "B2C", businessModel: "Subscription", aiDependency: "Core product is AI",
    productType: "Software", revenueModel: "$9/month per household", money: 25000, monthlyBurn: 4000,
  },
  invoice: {
    idea: "Invoicing and cash-flow tool for freelance designers that chases late payments automatically.",
    industry: "Fintech", customerType: "B2B", businessModel: "Subscription", aiDependency: "Medium",
    productType: "Software", revenueModel: "$19/month per freelancer", money: 40000, monthlyBurn: 6000,
  },
  pet: {
    idea: "Vet telehealth subscription with care reminders for first-time dog and cat owners.",
    industry: "Pet care", customerType: "B2C", businessModel: "Subscription", aiDependency: "Low",
    productType: "Services", revenueModel: "$15/month per pet", money: 30000, monthlyBurn: 5000,
  },
  tutor: {
    idea: "Marketplace connecting high school students with vetted college tutors for exam prep.",
    industry: "Education", customerType: "Marketplace", businessModel: "Marketplace", aiDependency: "Low",
    productType: "Software", revenueModel: "20% take rate per session", money: 20000, monthlyBurn: 3500,
  },
  factory: {
    idea: "Vibration sensors that predict breakdowns on factory equipment for mid-size manufacturers.",
    industry: "Manufacturing", customerType: "B2B", businessModel: "Subscription", aiDependency: "High",
    productType: "Hardware + software", revenueModel: "$300/month per machine", money: 150000, monthlyBurn: 15000,
  },
};

const B2B_WORDS = /\b(business(es)?|compan(y|ies)|teams?|enterprises?|clinics?|restaurants?|merchants?|accountants?|agencies|hospitals?|schools?|manufacturers?|retailers?|startups?|smbs?|freelancers?|employers?|operators?)\b/i;
const B2C_WORDS = /\b(parents?|families|family|consumers?|people|individuals?|students?|owners?|households?|gamers?|travell?ers?|shoppers?|patients?|kids|teens?|moms?|dads?|fans?)\b/i;

function inferCustomerType(idea) {
  const text = String(idea || "");
  if (/\bmarketplace\b/i.test(text)) return "Marketplace";
  const b2b = B2B_WORDS.test(text);
  const b2c = B2C_WORDS.test(text);
  if (b2c && !b2b) return "B2C";
  if (b2b && !b2c) return "B2B";
  return null;
}

function setCustomerHint(text) {
  const hint = $("customerTypeHint");
  if (hint) hint.textContent = text;
}

function applyPreset(key) {
  const preset = SIM_PRESETS[key];
  if (!preset) return;
  Object.entries(preset).forEach(([field, value]) => {
    const el = $(field);
    if (el) el.value = value;
  });
  customerTypeTouched = true;
  setCustomerHint("");
  document.querySelectorAll(".sim-preset").forEach((btn) => btn.classList.toggle("is-active", btn.dataset.preset === key));
  setStatus("Sample loaded. Tweak anything, then start the simulation.");
}

document.querySelectorAll(".sim-preset").forEach((btn) => {
  btn.addEventListener("click", () => applyPreset(btn.dataset.preset));
});

$("customerType")?.addEventListener("change", () => {
  customerTypeTouched = true;
  setCustomerHint("");
});

$("idea")?.addEventListener("input", () => {
  if (customerTypeTouched) return;
  const inferred = inferCustomerType($("idea").value);
  const select = $("customerType");
  if (inferred && select && select.value !== inferred) {
    select.value = inferred;
    setCustomerHint("(auto-detected)");
  }
});

window.addEventListener("DOMContentLoaded", () => {
  if (currentSimState) {
    renderSim(currentSimState);
  }
});
