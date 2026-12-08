import { analyzeIdeaText } from "./ideaAnalysis.mjs";
import { safeText } from "./utils.mjs";

function clampScore(value) {
  return Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
}

function uniqueIdeas(ideas) {
  const seen = new Set();
  return ideas.filter((idea) => {
    const key = safeText(idea).toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function buildImprovedVariants(idea, analysis = {}) {
  const sectorAdvice = analysis.advancedFeedback?.sectorAdvice || {};
  const wedges = analysis.mutations || analysis.advancedFeedback?.ideaVariants || [];
  const packWedges = [];
  const sector = safeText(analysis.ml?.features?.sector_group || sectorAdvice.sector || "information").replace(/_/g, " ");
  const buyer = safeText(sectorAdvice.buyer) || `a narrow ${sector} customer`;
  const base = safeText(idea);

  const variants = [
    ...wedges.slice(0, 2).map((wedge) => {
      const clean = safeText(wedge).replace(/^(Wedge version|Anti-failure version|Distribution-first version|Premium version|Data-moat version):\s*/i, "");
      return clean.includes(" for ") ? clean : `${clean} for ${buyer}`;
    }),
    `Paid pilot for ${buyer}: ${base.replace(/\.$/, "")}, sold as a 30-day outcome guarantee instead of a free AI demo.`,
    `Workflow wedge: help one ${sector} operator finish one urgent weekly job end-to-end, with a measurable time or money save before adding chat or marketplace features.`,
  ];

  if (Array.isArray(sectorAdvice.fatalMistakes) && sectorAdvice.fatalMistakes[0]) {
    variants.push(
      `Anti-failure rewrite: ${base.replace(/\.$/, "")}. Explicitly avoid "${sectorAdvice.fatalMistakes[0]}" and charge for the narrow workflow that proves the opposite.`
    );
  }

  return uniqueIdeas(variants).slice(0, 3);
}

export async function improveAndRescoreIdea(idea, fields = {}) {
  const originalIdea = safeText(idea);
  if (!originalIdea || originalIdea.length < 10) {
    throw new Error("Idea is too short. Add at least 10 characters.");
  }

  const original = await analyzeIdeaText(originalIdea, { ...fields, usePublicContext: false });
  const candidates = buildImprovedVariants(originalIdea, original);
  const scored = [];

  for (const variant of candidates) {
    const analysis = await analyzeIdeaText(variant, {
      ...fields,
      usePublicContext: false,
      sector_group: fields.sector_group || fields.sectorGroup || original.ml?.features?.sector_group || "",
    });
    scored.push({
      idea: variant,
      score: clampScore(analysis.viabilityScore),
      decision: analysis.decision,
      decisionReason: analysis.decisionReason,
      mutations: (analysis.mutations || []).slice(0, 2),
      nextTest: (analysis.liveExperiments || [])[0] || "",
      analysis,
    });
  }

  scored.sort((a, b) => b.score - a.score);
  const best = scored[0] || null;
  const originalScore = clampScore(original.viabilityScore);

  return {
    original: {
      idea: originalIdea,
      score: originalScore,
      decision: original.decision,
      decisionReason: original.decisionReason,
      analysis: original,
    },
    improved: scored,
    best,
    beforeAfter: best
      ? {
          beforeScore: originalScore,
          afterScore: best.score,
          delta: best.score - originalScore,
          beforeDecision: original.decision,
          afterDecision: best.decision,
          beforeIdea: originalIdea,
          afterIdea: best.idea,
          story: best.score >= originalScore
            ? `Sharpened from ${originalScore} to ${best.score} by narrowing the customer/job wedge.`
            : `Best rewrite scored ${best.score} vs original ${originalScore}; keep iterating on the wedge.`,
        }
      : null,
  };
}
