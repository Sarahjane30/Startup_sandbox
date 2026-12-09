// =============================================
//  Idea results: summary/detailed views, score breakdown, PDF export
// =============================================
(function () {
  const VIEW_KEY = "ideaResultView";
  const MODEL_NAMES = { xgboost: "XGBoost", randomForest: "Random Forest", ann: "Neural network" };
  const DECISION_BANDS = [
    [82, 100, "SCALE THE WEDGE"],
    [68, 81, "VALIDATE AGGRESSIVELY"],
    [54, 67, "NICHE DOWN"],
    [40, 53, "REBUILD THE ANGLE"],
    [25, 39, "PROVE DEMAND FIRST"],
    [0, 24, "DROP OR REINVENT"]
  ];
  const DECISION_COLORS = {
    "SCALE THE WEDGE": "#34d399",
    "VALIDATE AGGRESSIVELY": "#60a5fa",
    "NICHE DOWN": "#fbbf24",
    "REBUILD THE ANGLE": "#fb923c",
    "PROVE DEMAND FIRST": "#f87171",
    "DROP OR REINVENT": "#f87171"
  };
  const SIGNAL_LABELS = [
    ["namesCustomer", "Names a specific customer"],
    ["statesProblem", "States the problem or pain"],
    ["statesOutcome", "States a concrete outcome"],
    ["namesBuyerOrPricing", "Says who pays / how it charges"],
    ["hasDistribution", "Mentions a distribution channel"],
    ["hasMoat", "Mentions a data or workflow moat"]
  ];

  let lastData = null;

  const byId = (id) => document.getElementById(id);

  function esc(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function plain(value) {
    const div = document.createElement("div");
    div.innerHTML = String(value ?? "");
    return (div.textContent || "")
      .replace(/^(Wedge version|Anti-failure version|Distribution-first version|Premium version|Data-moat version|WILD PIVOT):\s*/i, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function signed(n) {
    const v = Math.round(Number(n) || 0);
    return v > 0 ? `+${v}` : v < 0 ? `\u2212${Math.abs(v)}` : "0";
  }

  function pct(n) {
    return `${Math.round((Number(n) || 0) * 100)}%`;
  }

  function shortReason(a) {
    const reason = plain(a.decisionReason)
      .replace(/^Harsh Truth:\s*[^.]+\.\s*/i, "")
      .replace(/^This scores \d+\/100\.\s*/i, "");
    const sentences = reason.split(/(?<=[.!?])\s+/).filter(Boolean);
    return sentences.slice(0, 2).join(" ");
  }

  function scoreBreakdown(a) {
    const d = a.ml?.scoreDetails || {};
    const preds = a.ml?.modelPredictions || {};
    const finalScore = Number(a.viabilityScore ?? d.score ?? 0);
    const models = Object.keys(MODEL_NAMES)
      .filter((key) => Number.isFinite(Number(preds[key]?.successProbability)))
      .map((key) => ({
        name: MODEL_NAMES[key],
        pct: Math.round(Number(preds[key].successProbability) * 100),
        weight: Number(preds[key].weight || 0)
      }));

    const steps = [
      {
        label: "ML model ensemble",
        short: "model",
        detail: models.length
          ? `Weighted success probability: ${models.map((m) => `${m.name} ${m.pct}% \u00d7 ${m.weight}`).join(" + ")}`
          : "Success probability from the local ML model",
        value: Number(d.rawModelScore ?? 50),
        base: true
      },
      {
        label: "Similar successful startups",
        short: "similar successes",
        detail: `Closest successful/reference startup is ${pct(d.bestPositiveSimilarity)} similar to your idea (max +12)`,
        value: Number(d.evidenceBoost || 0)
      },
      {
        label: "Similar failures & sector risk",
        short: "failure risk",
        detail: `Closest failed startup is ${pct(d.bestFailureSimilarity)} similar; the top failure pattern shows up in ${pct(d.dominantRiskRate)} of nearby failures (max \u221216)`,
        value: -Number(d.failurePenalty || 0)
      },
      {
        label: "Clarity",
        short: "clarity",
        detail: Array.isArray(d.clarityParts)
          ? d.clarityParts.map((part) => `${part.label} (${signed(part.value)})`).join(" \u00b7 ")
          : "Customer, pricing model and AI moat signals",
        value: Number(d.clarityAdjustment || 0)
      },
      {
        label: "Idea specificity",
        short: "specificity",
        detail: `Your description scored ${Number(d.ideaQualityScore || 0)}/100 for specificity (55 is neutral)`,
        value: Number(d.ideaQualityAdjustment || 0)
      }
    ];

    const subtotal = steps.reduce((sum, step) => sum + step.value, 0);
    const residual = finalScore - subtotal;
    if (Number(d.confidenceShrink || 0) > 0.005) {
      steps.push({
        label: "Confidence adjustment",
        short: "low data",
        detail: `Pulled ${pct(d.confidenceShrink)} toward 50 because few comparable startups were found in this sector`,
        value: residual
      });
    } else if (residual !== 0) {
      steps.push({ label: "Rounding / clamping to 0\u2013100", short: "rounding", detail: "", value: residual });
    }

    const band = DECISION_BANDS.find(([min, max]) => finalScore >= min && finalScore <= max) || DECISION_BANDS[DECISION_BANDS.length - 1];
    const signals = d.signals || {};
    return { steps, finalScore, band, signals, hasSignals: Object.keys(signals).length > 0 };
  }

  function formulaText(breakdown) {
    const [base, ...rest] = breakdown.steps;
    const parts = [`Model ${Math.round(base.value)}`]
      .concat(rest.filter((s) => Math.round(s.value) !== 0).map((s) => `${signed(s.value)} ${s.short}`));
    return `${parts.join(" \u00b7 ")} = ${breakdown.finalScore}`;
  }

  function renderSignals(signals) {
    return `<div class="idea-signal-row">${SIGNAL_LABELS.map(([key, label]) => {
      const ok = Boolean(signals[key]);
      return `<span class="idea-signal ${ok ? "is-ok" : "is-missing"}">${ok ? "\u2713" : "\u2717"} ${esc(label)}</span>`;
    }).join("")}</div>`;
  }

  function renderBreakdown(a) {
    const el = byId("ideaScoreBreakdown");
    if (!el) return;
    const b = scoreBreakdown(a);
    const maxAbs = Math.max(12, ...b.steps.slice(1).map((s) => Math.abs(s.value)));

    const rows = b.steps.map((step) => {
      const value = Math.round(step.value);
      const width = step.base ? Math.min(100, Math.max(0, value)) : Math.round((Math.abs(value) / maxAbs) * 100);
      const tone = step.base ? "is-base" : value > 0 ? "is-plus" : value < 0 ? "is-minus" : "is-zero";
      return `
        <div class="score-step ${tone}">
          <div class="score-step-text">
            <strong>${esc(step.label)}</strong>
            ${step.detail ? `<em>${esc(step.detail)}</em>` : ""}
          </div>
          <div class="score-step-bar"><span style="width:${width}%"></span></div>
          <div class="score-step-value">${step.base ? value : signed(value)}</div>
        </div>`;
    }).join("");

    const bands = DECISION_BANDS.map(([min, max, name]) => `
      <span class="score-band ${name === b.band[2] ? "is-current" : ""}" style="--band:${DECISION_COLORS[name]}">
        ${min}\u2013${max} ${esc(name)}
      </span>`).join("");

    const ml = a.ml || {};
    const drivers = ml.scoreDrivers?.drivers || a.advancedFeedback?.scoreDrivers?.drivers || [];
    const weights = ml.ensembleWeights || {};
    const preds = ml.modelPredictions || {};
    const weightLine = ["xgboost", "random_forest", "ann"]
      .map((key) => {
        const label = key === "random_forest" ? "RF" : key === "xgboost" ? "XGB" : "ANN";
        const w = weights[key];
        const p = preds[key === "random_forest" ? "randomForest" : key]?.successProbability;
        if (w == null) return null;
        return `${label} ${Math.round(Number(w) * 100)}%${p != null ? ` @ ${Math.round(Number(p) * 100)}` : ""}`;
      })
      .filter(Boolean)
      .join(" \u00b7 ");
    const driverHtml = drivers.length
      ? `<div class="evidence-subhead">Text + evidence adjustments</div>
         <ul class="score-driver-list">${drivers.map((d) => {
           const delta = Number(d.delta || 0);
           const sign = delta >= 0 ? "+" : "";
           return `<li><strong>${esc(d.factor)}</strong>: ${sign}${delta.toFixed(3)} <em>${esc(d.detail || "")}</em></li>`;
         }).join("")}</ul>`
      : "";
    const founder = ml.features?.founderProfile || ml.scoreDrivers?.founderProfile || {};
    const founderHtml = founder.stage
      ? `<div class="evidence-subhead">Founder profile</div>
         <p class="score-note" style="margin-top:0">Stage ${esc(founder.stage)} · skills ${esc((founder.skills || []).join(", ") || "none")} · budget ${esc(founder.budgetUsd ?? 0)}</p>`
      : "";
    const comps = (a.advancedFeedback?.successComparables || ml.comparables?.successfulMatches || [])
      .filter((item) => item?.description || item?.whySimilar)
      .slice(0, 3);
    const compsHtml = comps.length
      ? `<div class="evidence-subhead">Richer success comps</div>
         <ul class="score-driver-list">${comps.map((item) => `
           <li><strong>${esc(item.name || "Comparable")}</strong>
           <em>${esc(item.description || item.whySimilar || "")}</em></li>`).join("")}</ul>`
      : "";

    el.innerHTML = `
      <div class="score-steps">${rows}
        <div class="score-step is-total">
          <div class="score-step-text"><strong>Final score</strong></div>
          <div class="score-step-bar"><span style="width:${b.finalScore}%"></span></div>
          <div class="score-step-value">${b.finalScore}</div>
        </div>
      </div>
      ${weightLine ? `<div class="evidence-subhead">Ensemble mix</div><p class="score-note" style="margin-top:0">${esc(weightLine)}</p>` : ""}
      ${driverHtml}
      ${founderHtml}
      ${compsHtml}
      <div class="evidence-subhead">Decision bands</div>
      <div class="score-band-row">${bands}</div>
      ${b.hasSignals ? `<div class="evidence-subhead">What the model looked for in your description</div>${renderSignals(b.signals)}` : ""}
      <p class="score-note">The ML models score the startup profile (sector, funding, age) learned from historical startup data. Similarity search then compares your text with real successful and failed startups, and the description itself is checked for specificity. Radar sub-scores are derived from the final score plus funding and company-age signals.</p>`;
  }

  function renderSummary(data) {
    const el = byId("ideaSummary");
    if (!el) return;
    const a = data.analysis || {};
    const b = scoreBreakdown(a);
    const decision = a.decision || b.band[2];
    const color = DECISION_COLORS[decision] || "var(--text)";
    const cell = (label, text) => text ? `<div class="idea-summary-cell"><span>${esc(label)}</span><p>${esc(text)}</p></div>` : "";

    el.innerHTML = `
      <article class="card idea-summary-card">
        <div class="idea-summary-top">
          <div class="idea-summary-score"><strong>${esc(b.finalScore)}</strong><span>/100</span></div>
          <div class="idea-summary-head">
            <div class="idea-summary-decision" style="color:${color}">${esc(decision)}</div>
            <p>${esc(shortReason(a))}</p>
          </div>
        </div>
        <div class="idea-summary-formula" title="How the score was built">${esc(formulaText(b))}</div>
        <div class="idea-summary-grid">
          ${cell("Focus wedge", plain((a.mutations || [])[0]))}
          ${cell("Next test", plain((a.liveExperiments || [])[0]))}
          ${cell("Likely failure mode", plain(a.mistakePredictor).split(/(?<=[.!?])\s+/)[0])}
        </div>
        ${b.hasSignals ? renderSignals(b.signals) : ""}
        <button type="button" class="idea-summary-more" data-goto-breakdown>See full breakdown \u2192</button>
      </article>`;

    el.querySelector("[data-goto-breakdown]")?.addEventListener("click", () => {
      setView("detailed");
      byId("ideaScoreCard")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  function setView(view) {
    const detailed = view === "detailed";
    try { localStorage.setItem(VIEW_KEY, detailed ? "detailed" : "summary"); } catch {}
    const results = byId("ideaResults");
    results?.classList.toggle("is-summary-view", !detailed);
    document.querySelectorAll(".idea-view-btn").forEach((btn) => {
      const active = btn.dataset.view === (detailed ? "detailed" : "summary");
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    });
    if (detailed) window.ideaChartInstance?.resize?.();
  }

  function savedView() {
    try { return localStorage.getItem(VIEW_KEY) || "summary"; } catch { return "summary"; }
  }

  // ─── PDF export ────────────────────────────────────────────────
  function pdfText(value) {
    return plain(value)
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/[\u2013\u2014\u2212]/g, "-")
      .replace(/\u2192/g, "->")
      .replace(/\u00d7/g, "x")
      .replace(/\u00b7/g, "|")
      .replace(/\u2026/g, "...")
      .replace(/[^\x09\x0A\x0D\x20-\x7E\u00A0-\u00FF]/g, "")
      .trim();
  }

  function downloadPdf() {
    if (!lastData) return;
    const jsPDF = window.jspdf?.jsPDF;
    if (!jsPDF) {
      window.print();
      return;
    }

    const data = lastData;
    const a = data.analysis || {};
    const adv = a.advancedFeedback || {};
    const b = scoreBreakdown(a);
    const decision = a.decision || b.band[2];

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
      const str = pdfText(value);
      if (!str) return;
      doc.setFont("helvetica", bold ? "bold" : "normal");
      doc.setFontSize(size);
      doc.setTextColor(...color);
      const lines = doc.splitTextToSize(str, W - indent);
      const lh = size * 1.35;
      for (const line of lines) {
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
      items.map(pdfText).filter(Boolean).forEach((item) => {
        ensure(14);
        doc.setFillColor(79, 142, 255);
        doc.circle(M + 4, y + 6.5, 1.8, "F");
        text(item, { indent: 14, gap: 3 });
      });
    };
    const bar = (label, value, color) => {
      ensure(20);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9.5);
      doc.setTextColor(40, 44, 60);
      doc.text(pdfText(label), M, y + 10);
      const x = M + 150;
      const bw = W - 190;
      doc.setFillColor(232, 236, 245);
      doc.roundedRect(x, y + 3, bw, 8, 3, 3, "F");
      doc.setFillColor(...color);
      doc.roundedRect(x, y + 3, Math.max(2, (bw * Math.max(0, Math.min(100, value))) / 100), 8, 3, 3, "F");
      doc.text(String(Math.round(value)), x + bw + 10, y + 10);
      y += 18;
    };

    // Header band
    doc.setFillColor(11, 16, 32);
    doc.rect(0, 0, pageW, 112, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(150, 160, 190);
    doc.text("STARTUP SANDBOX  |  IDEA VALIDATION REPORT", M, 38);
    doc.setFontSize(20);
    doc.setTextColor(255, 255, 255);
    doc.text(pdfText(decision), M, 70);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(150, 160, 190);
    doc.text(`Generated ${new Date(data.generatedAt || Date.now()).toLocaleString()}`, M, 90);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(40);
    doc.setTextColor(96, 165, 250);
    doc.text(String(b.finalScore), pageW - M - 50, 76, { align: "right" });
    doc.setFontSize(14);
    doc.setTextColor(150, 160, 190);
    doc.text("/100", pageW - M, 76, { align: "right" });
    y = 136;

    heading("Your idea");
    text(data.idea || "", { size: 11, color: [20, 24, 40] });

    heading("Summary");
    text(shortReason(a), { size: 10.5 });
    text(`Score formula: ${formulaText(b)}`, { size: 9.5, color: [90, 98, 120] });

    heading("How this score was calculated");
    b.steps.forEach((step) => {
      ensure(30);
      const value = Math.round(step.value);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(10);
      doc.setTextColor(20, 24, 40);
      doc.text(pdfText(step.label), M, y + 10);
      doc.setTextColor(...(step.base ? [79, 110, 220] : value > 0 ? [22, 163, 74] : value < 0 ? [220, 38, 38] : [110, 118, 140]));
      doc.text(step.base ? String(value) : pdfText(signed(value)), pageW - M, y + 10, { align: "right" });
      y += 14;
      if (step.detail) text(step.detail, { size: 8.5, color: [100, 108, 130], gap: 5 });
      else y += 4;
    });
    ensure(24);
    doc.setDrawColor(210, 214, 225);
    doc.setLineWidth(0.6);
    doc.line(M, y, pageW - M, y);
    y += 6;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.setTextColor(20, 24, 40);
    doc.text("Final score", M, y + 11);
    doc.text(`${b.finalScore}/100  (${b.band[0]}-${b.band[1]}: ${b.band[2]})`, pageW - M, y + 11, { align: "right" });
    y += 24;

    if (b.hasSignals) {
      heading("What the model looked for in your description");
      SIGNAL_LABELS.forEach(([key, label]) => {
        text(`${b.signals[key] ? "[x]" : "[ ]"}  ${label}`, { size: 9.5, color: b.signals[key] ? [22, 120, 74] : [160, 60, 60], gap: 1 });
      });
      y += 4;
    }

    heading("Dimensions");
    bar("Market potential", Number(a.marketPotential || 0), [96, 165, 250]);
    bar("Execution feasibility", Number(a.executionFeasibility || 0), [139, 92, 246]);
    bar("Defensibility", Number(a.defensibility || 0), [52, 211, 153]);
    bar("Capital efficiency", Number(a.capitalEfficiency || 0), [251, 191, 36]);

    heading("Focus wedges");
    bullets([...(a.mutations || []), a.crazyPivot ? `Pivot: ${plain(a.crazyPivot)}` : ""]);

    heading("Next tests (7 days)");
    bullets(a.liveExperiments || []);

    heading("Likely failure mode");
    text(a.mistakePredictor);

    heading("Hidden opportunity");
    text(adv.personalizedAdvice || a.hiddenOpportunity);

    const refs = [...(adv.referenceComparables || []), ...(adv.successComparables || [])].slice(0, 4);
    const fails = (adv.failureComparables || []).slice(0, 3);
    const risks = adv.sectorRisks || [];
    if (refs.length || fails.length || risks.length) {
      heading("Evidence");
      if (refs.length) {
        text("Closest successful / reference startups", { bold: true, size: 9.5, gap: 2 });
        bullets(refs.map((r) => `${r.name || "Comparable"}${r.sector ? ` (${r.sector})` : ""} - ${pct(r.similarity)} similar`));
      }
      if (fails.length) {
        text("Closest failed startups", { bold: true, size: 9.5, gap: 2 });
        bullets(fails.map((r) => `${r.name || "Startup"}${r.whyFailed ? `: ${r.whyFailed}` : ""} - ${pct(r.similarity)} similar`));
      }
      if (risks.length) {
        text("Sector failure patterns", { bold: true, size: 9.5, gap: 2 });
        bullets(risks.slice(0, 4).map((r) => `${r.risk}: ${pct(r.rate)} of nearby failures`));
      }
    }

    heading("Model");
    text(a.ml?.model || "Local hybrid startup model", { size: 9, color: [90, 98, 120] });
    if (a.llm?.provider === "gemini" && a.llm?.used) text(`Feedback reviewed by ${a.llm.model}`, { size: 9, color: [90, 98, 120] });

    const pages = doc.getNumberOfPages();
    for (let i = 1; i <= pages; i += 1) {
      doc.setPage(i);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(8);
      doc.setTextColor(150, 156, 175);
      doc.text("Startup Sandbox", M, pageH - 24);
      doc.text(`Page ${i} of ${pages}`, pageW - M, pageH - 24, { align: "right" });
    }

    const slug = pdfText(data.idea || "idea").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "idea";
    doc.save(`idea-report-${slug}.pdf`);
  }

  function downloadMarkdown() {
    if (!lastData) return;
    const data = lastData;
    const a = data.analysis || {};
    const adv = a.advancedFeedback || {};
    const b = scoreBreakdown(a);
    const lines = [
      `# Idea validation report`,
      ``,
      `**Score:** ${b.finalScore}/100`,
      `**Decision:** ${a.decision || b.band[2]}`,
      `**Generated:** ${new Date(data.generatedAt || Date.now()).toLocaleString()}`,
      ``,
      `## Idea`,
      plain(data.idea || ""),
      ``,
      `## Summary`,
      shortReason(a),
      ``,
      `## Score formula`,
      formulaText(b),
      ``,
      `## Focus wedges`,
      ...(a.mutations || []).map((item) => `- ${plain(item)}`),
      a.crazyPivot ? `- Pivot: ${plain(a.crazyPivot)}` : "",
      ``,
      `## Next tests`,
      ...(a.liveExperiments || []).map((item) => `- ${plain(item)}`),
      ``,
      `## Likely failure mode`,
      plain(a.mistakePredictor),
      ``,
      `## Hidden opportunity`,
      plain(adv.personalizedAdvice || a.hiddenOpportunity),
      ``,
      `## Success comps`,
      ...((adv.successComparables || []).slice(0, 4).map((item) =>
        `- ${plain(item.name)}${item.description ? `: ${plain(item.description)}` : ""} (${pct(item.similarity)} similar)`
      )),
      ``,
      `## Feature contributions`,
      ...((a.ml?.featureContributions || []).map((item) =>
        `- ${plain(item.feature)}: ${Number(item.contribution || 0).toFixed(4)}`
      )),
    ].filter((line) => line != null);
    const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    const slug = plain(data.idea || "idea").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "idea";
    anchor.href = url;
    anchor.download = `idea-report-${slug}.md`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  function render(data) {
    lastData = data;
    const a = data?.analysis || {};
    renderSummary(data);
    renderBreakdown(a);
    setView(savedView());
  }

  document.querySelectorAll(".idea-view-btn").forEach((btn) => {
    btn.addEventListener("click", () => setView(btn.dataset.view));
  });
  byId("ideaPdfBtn")?.addEventListener("click", () => {
    try {
      downloadPdf();
    } catch (err) {
      console.error(err);
      window.print();
    }
  });
  byId("ideaMdBtn")?.addEventListener("click", () => {
    try {
      downloadMarkdown();
    } catch (err) {
      console.error(err);
    }
  });

  window.IdeaReport = { render, setView, downloadPdf, downloadMarkdown };
})();
