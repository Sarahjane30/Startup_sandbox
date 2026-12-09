"""JSON adapter for the Startup Sandbox simulation model.

This file connects the browser/server API to the local simulation model:
StartupAgent + SimulationEngine + ScenarioEngine + ProbabilityEngine.
"""

import json
import re
import random
import sys

from simulation_engine import SimulationEngine
from startup_agent import StartupAgent
from investor_engine import InvestorEngine
from news_engine import NewsEngine
from pet_engine import PetEngine
from sector_questions import SECTOR_DECISION_BANK
from sector_question_bank import build_question_deck, canonical_sector, question_for_month, resolve_question, final_report
from sim_ml_engine import model_info, predict_decision_effects, predict_survival_probability, train_simulation_model


OPERATING_CATEGORIES = [
    ("rnd", "R&D"),
    ("marketing", "Marketing"),
    ("compliance", "Compliance"),
    ("clinical_ops", "Clinical Ops"),
    ("hiring", "Hiring"),
    ("cloud", "Cloud Costs"),
    ("founder_salary", "Founder Salary"),
]


def safe_text(value, fallback=""):
    text = str(value or "").strip()
    return text if text else fallback


def number(value, fallback=0):
    try:
        return float(value)
    except (TypeError, ValueError):
        return fallback


def clamp(value, low=0, high=100):
    return max(low, min(high, round(number(value), 2)))


def clamp_int(value, low=1, high=24):
    return int(max(low, min(high, round(number(value), 0))))


SECTOR_RULES = [
    ("Education", r"education|edtech|students?|schools?|teachers?|tutor\w*|learning|courses?|exams?"),
    ("Healthcare", r"health\w*|medical|patients?|clinics?|doctors?|nurses?|therapy"),
    ("Fintech", r"fintech|finance|banks?|banking|payments?|invoic\w*|accounting|tax|insurance|loans?"),
    ("Retail", r"retail|e-?commerce|commerce|shops?|stores?|marketplace|merchants?"),
    ("Food Services", r"food|restaurants?|meals?|kitchens?|hospitality|cafes?|grocer\w*|recipes?"),
    ("Manufacturing", r"manufacturing|factor(y|ies)|industrial|logistics|supply chain|hardware"),
    ("Pet Care", r"pets?|dogs?|cats?|vets?|veterinary|animals?"),
    ("AI", r"ai|artificial intelligence|machine learning|ml|llms?|agents?"),
]


def infer_sector(startup):
    if safe_text(startup.get("sector")):
        return safe_text(startup.get("sector"))
    text = " ".join(str(startup.get(k, "")) for k in ["industry", "idea"]).lower()
    for sector, pattern in SECTOR_RULES:
        if re.search(rf"\b({pattern})\b", text):
            return sector
    return "SaaS"


def founder_archetype(founder):
    raw = safe_text(founder.get("personality") or founder.get("founderType"), "Visionary").lower()
    if "technical" in raw:
        return "Engineer"
    if "marketer" in raw:
        return "Hustler"
    if "repeat" in raw:
        return "Serial"
    if "perfectionist" in raw:
        return "Cautious"
    return "Visionary"


def build_agent(founder, startup):
    cash = number(founder.get("money"), 25000)
    burn = max(500, number(founder.get("monthlyBurn"), 4000))
    team = max(1, int(number(founder.get("teamSize"), 2)))
    has_tech = safe_text(founder.get("technicalCofounder"), "Yes").lower() == "yes"
    stage = safe_text(startup.get("startupStage") or startup.get("stage"), "Idea")
    audience = safe_text(founder.get("audience"), "No audience").lower()
    experience = safe_text(founder.get("industryExperience"), "Medium").lower()
    risk = safe_text(founder.get("riskTolerance"), "Medium").lower()

    audience_boost = 20 if "large" in audience else 9 if "small" in audience else 0
    experience_boost = 12 if "high" in experience else -8 if "low" in experience else 0
    risk_boost = 8 if "high" in risk else -5 if "low" in risk else 0
    stage_revenue = 0
    customers = 20 + audience_boost + max(0, experience_boost)
    if "revenue" in stage.lower():
        stage_revenue = 2500
        customers += 30
    elif "launched" in stage.lower():
        customers += 18
    elif "mvp" in stage.lower():
        customers += 8

    agent = StartupAgent(
        name=safe_text(startup.get("name"), "Sandbox Startup"),
        sector=infer_sector(startup),
        stage=stage,
        tagline=safe_text(startup.get("idea"), "A new startup experiment")[:140],
        founder_name=safe_text(founder.get("name"), "Founder"),
        founder_archetype=founder_archetype(founder),
        cash=cash,
        funding=max(0, cash - 5000),
        burn_rate=burn,
        employees=team,
        revenue=stage_revenue,
        customer_count=max(0, int(customers)),
        mrr_growth=8 + audience_boost / 4 + max(0, experience_boost / 3),
        morale=clamp(58 + (8 if has_tech else -8) + risk_boost),
        retention=clamp(35 + experience_boost + (6 if has_tech else -5)),
        investor_confidence=clamp(28 + audience_boost + experience_boost),
        founder_stress=clamp(60 - min(cash / burn, 10) * 2 + (8 if "part" in safe_text(founder.get("timeCommitment")).lower() else 0)),
        innovation_score=clamp(55 + (10 if "ai" in safe_text(startup.get("aiDependency")).lower() else 0)),
        product_quality=clamp(42 + (12 if has_tech else -8) + max(0, experience_boost / 2)),
        tech_debt=clamp(30 + (18 if not has_tech else -8)),
        competition_pressure=clamp(38 + (8 if agent_sector_is_hot(infer_sector(startup)) else 0)),
    )
    agent.current_month = 0
    agent.recompute_derived()
    return agent


def simulation_month_limit(startup):
    return clamp_int((startup or {}).get("simulationMonths"), 1, 24)


def agent_sector_is_hot(sector):
    return sector in {"AI", "Fintech", "Healthcare", "Pet Care"}


def visible_from_agent(agent, risk_score=None, survival_probability=None):
    health = clamp(agent.startup_health)
    survival = round((survival_probability or 0) * 100) if survival_probability is not None else health
    raw_runway = round(agent.runway, 1)
    display_runway = min(raw_runway, 24)
    return {
        "cash": round(agent.cash),
        "runwayMonths": display_runway,
        "rawRunwayMonths": raw_runway,
        "runwayCapped": raw_runway > 24,
        "users": int(agent.customer_count),
        "revenue": round(agent.revenue),
        "retention": round(agent.retention),
        "equityLeft": round(max(0, 100 - getattr(agent, "dilution", 0))),
        "dilution": round(max(0, 100 - max(0, 100 - getattr(agent, "dilution", 0)))),
        "teamSize": int(agent.employees),
        "growth": clamp(agent.mrr_growth * 4, 0, 100),
        "healthScore": health,
        "founderStress": round(agent.founder_stress),
        "morale": round(agent.morale),
        "investorInterest": round(agent.investor_confidence),
        "technicalDebt": round(agent.tech_debt),
        "survivalProbability": survival,
        "riskScore": round(risk_score or 0),
    }


def hidden_from_agent(agent):
    return {
        "investorConfidence": round(agent.investor_confidence),
        "teamTrust": round(agent.morale),
        "marketHype": round(agent.press_coverage),
        "founderBurnout": round(agent.burnout_risk or agent.founder_stress),
        "competition": round(agent.competition_pressure),
        "virality": round(agent.mrr_growth * 3),
        "productQuality": round(agent.product_quality),
        "customerPain": round((agent.retention + agent.nps) / 2),
    }


def default_operating_budget(agent):
    available = max(0, min(agent.cash, max(agent.burn_rate * 1.2, 1000)))
    sector = agent.sector
    weights = {
        "rnd": 0.22,
        "marketing": 0.18,
        "compliance": 0.12,
        "clinical_ops": 0.10,
        "hiring": 0.14,
        "cloud": 0.14,
        "founder_salary": 0.10,
    }
    if sector == "Healthcare":
        weights.update({"compliance": 0.18, "clinical_ops": 0.17, "marketing": 0.11})
    elif sector == "Food Services":
        weights.update({"marketing": 0.22, "clinical_ops": 0.18, "compliance": 0.08, "cloud": 0.08})
    elif sector == "Manufacturing":
        weights.update({"rnd": 0.26, "clinical_ops": 0.18, "cloud": 0.06, "marketing": 0.10})
    elif sector == "AI":
        weights.update({"rnd": 0.28, "cloud": 0.20, "compliance": 0.08})
    elif sector == "Fintech":
        weights.update({"compliance": 0.22, "marketing": 0.14, "cloud": 0.12})
    elif sector == "Retail":
        weights.update({"marketing": 0.26, "clinical_ops": 0.04, "cloud": 0.08})

    total_weight = sum(weights.values()) or 1
    allocations = {key: round(available * weights[key] / total_weight) for key, _ in OPERATING_CATEGORIES}
    return {
        "cashAvailable": round(agent.cash),
        "suggestedSpend": round(available),
        "categories": [{"key": key, "label": category_label(key, label, sector), "amount": allocations[key]} for key, label in OPERATING_CATEGORIES],
    }


SECTOR_CATEGORY_LABELS = {
    "clinical_ops": {
        "Healthcare": "Clinical Ops",
        "Food Services": "Food & Supply Ops",
        "Pet Care": "Vet & Care Ops",
        "Retail": "Fulfillment",
        "Manufacturing": "Production Ops",
        "Education": "Teaching & Content",
        "EdTech": "Teaching & Content",
        "Fintech": "Risk Ops",
        "AI": "Data & Evaluation",
    },
    "compliance": {
        "Food Services": "Food Safety & Licenses",
        "Manufacturing": "Safety & Certification",
        "Education": "Student Privacy",
        "EdTech": "Student Privacy",
        "AI": "Trust & Safety",
    },
}


def category_label(key, default_label, sector):
    labels = SECTOR_CATEGORY_LABELS.get(key)
    if not labels:
        return default_label
    return labels.get(sector) or ("Customer Success" if key == "clinical_ops" else "Legal & Compliance")


# Sector economics used to teach: profit ≠ selling price − cost price.
SECTOR_COST_PROFILE = {
    "Manufacturing": {"cogsRate": 0.42, "fixed": 4200, "salesTax": 0.04, "minCapital": 80000, "fixedLabel": "Factory lease, insurance, utilities"},
    "Healthcare": {"cogsRate": 0.28, "fixed": 3600, "salesTax": 0.0, "minCapital": 50000, "fixedLabel": "Clinic rent, malpractice cover, records systems"},
    "Food Services": {"cogsRate": 0.38, "fixed": 2800, "salesTax": 0.07, "minCapital": 25000, "fixedLabel": "Kitchen lease, permits, cold storage"},
    "Retail": {"cogsRate": 0.45, "fixed": 2200, "salesTax": 0.06, "minCapital": 20000, "fixedLabel": "Storage, returns desk, payment rails"},
    "Fintech": {"cogsRate": 0.12, "fixed": 2500, "salesTax": 0.0, "minCapital": 35000, "fixedLabel": "Compliance tooling, bank rails, SOC2 basics"},
    "AI": {"cogsRate": 0.18, "fixed": 1800, "salesTax": 0.0, "minCapital": 20000, "fixedLabel": "GPU/API baseline, model hosting seats"},
    "EdTech": {"cogsRate": 0.16, "fixed": 1600, "salesTax": 0.0, "minCapital": 18000, "fixedLabel": "Content tools, LMS seats, student support"},
    "Education": {"cogsRate": 0.16, "fixed": 1600, "salesTax": 0.0, "minCapital": 18000, "fixedLabel": "Classroom tools and support seats"},
    "Pet Care": {"cogsRate": 0.30, "fixed": 2000, "salesTax": 0.05, "minCapital": 18000, "fixedLabel": "Clinic/space lease and supply fridge"},
    "SaaS": {"cogsRate": 0.14, "fixed": 1500, "salesTax": 0.0, "minCapital": 15000, "fixedLabel": "Software seats, support tools, office basics"},
}


def sector_cost_profile(sector):
    return SECTOR_COST_PROFILE.get(sector) or SECTOR_COST_PROFILE["SaaS"]


def capital_reality_check(agent, startup=None):
    """Surface undercapitalization for capital-intensive ideas."""
    profile = sector_cost_profile(agent.sector)
    minimum = profile["minCapital"]
    cash = max(0.0, number(agent.cash))
    product = safe_text((startup or {}).get("productType")).lower()
    hardware = any(token in product for token in ("hardware", "device", "robot", "factory", "machine"))
    if hardware:
        minimum = max(minimum, 100000)
    gap = max(0.0, minimum - cash)
    severity = "ok"
    if cash <= 0:
        severity = "critical"
    elif cash < minimum * 0.25:
        severity = "critical"
    elif cash < minimum * 0.6:
        severity = "high"
    elif cash < minimum:
        severity = "warn"
    return {
        "sector": agent.sector,
        "cash": round(cash),
        "recommendedMinCapital": int(minimum),
        "gap": round(gap),
        "severity": severity,
        "message": (
            f"${round(cash):,} is far below a realistic {agent.sector} capitalization (~${int(minimum):,}). "
            "You will feel fixed costs, compliance, and delivery costs before product margin ever looks like SP − CP."
            if gap > 0
            else f"Starting cash clears a rough {agent.sector} floor (~${int(minimum):,}). Still watch tax, fixed overhead, and COGS."
        ),
    }


def compute_monthly_pnl(agent, allocation=None):
    """Build a teaching P&L: revenue is not profit; tax and fixed costs still hit."""
    profile = sector_cost_profile(agent.sector)
    allocation = allocation or {key: 0 for key, _ in OPERATING_CATEGORIES}
    for key, _ in OPERATING_CATEGORIES:
        allocation.setdefault(key, 0)

    revenue = max(0.0, number(agent.revenue))
    opex = sum(max(0.0, number(allocation.get(key))) for key, _ in OPERATING_CATEGORIES)
    # Variable delivery cost scales with sales + active customers (not with OpEx sliders).
    unit = 2.8 if agent.sector in {"Manufacturing", "Food Services", "Retail", "Pet Care", "Healthcare"} else 1.1
    cogs = revenue * profile["cogsRate"] + max(0.0, number(agent.customer_count)) * unit
    gross_profit = revenue - cogs
    # Undercapitalized companies still owe a floor; cash-starved runs feel the squeeze.
    cash_factor = 1.0 if agent.cash >= profile["minCapital"] * 0.35 else 0.72
    fixed = float(profile["fixed"]) * cash_factor
    # Lean teams still pay a floor; bigger discretionary payroll raises employer burden.
    payroll_base = max(0.0, number(allocation.get("hiring"))) + max(0.0, number(allocation.get("founder_salary")))
    payroll_tax = payroll_base * 0.125 + max(0.0, agent.employees - 1) * 180
    sales_tax = revenue * profile["salesTax"]
    # Simplified income tax on contribution after opex + fixed (teaching model, not legal advice).
    contribution = revenue - cogs - opex - fixed - payroll_tax - sales_tax
    income_tax = max(0.0, contribution) * 0.15
    total_outflow = opex + cogs + fixed + payroll_tax + sales_tax + income_tax
    net = revenue - total_outflow
    naive_margin = revenue  # what beginners assume when they only think "sales"
    lines = [
        {"key": "revenue", "label": "Gross revenue (sales)", "amount": round(revenue), "kind": "in", "teach": "This is the 'selling price' side people obsess over."},
        {"key": "cogs", "label": "COGS / delivery cost", "amount": -round(cogs), "kind": "out", "teach": "Ingredients, fulfillment, compute, support — not free just because you sold something."},
        {"key": "gross", "label": "Gross profit", "amount": round(gross_profit), "kind": "subtotal", "teach": "Even here you are not done. Gross ≠ take-home."},
        {"key": "opex", "label": "Operating budget (your mix)", "amount": -round(opex), "kind": "out", "teach": "R&D, marketing, compliance, hiring, cloud, founder pay — choices you allocate."},
        {"key": "fixed", "label": f"Fixed overhead · {profile['fixedLabel']}", "amount": -round(fixed), "kind": "out", "teach": "Rent, insurance, baseline tools hit even if sales are quiet."},
        {"key": "payroll_tax", "label": "Payroll taxes & employer fees", "amount": -round(payroll_tax), "kind": "out", "teach": "Hiring and salary create statutory costs on top of the paycheck."},
        {"key": "sales_tax", "label": "Sales / transaction taxes", "amount": -round(sales_tax), "kind": "out", "teach": "Some sectors owe tax on sales volume before you celebrate revenue."},
        {"key": "income_tax", "label": "Income tax on contribution", "amount": -round(income_tax), "kind": "out", "teach": "When contribution turns positive, tax shows up. Profitability is not SP − CP."},
        {"key": "net", "label": "Net cash this month", "amount": round(net), "kind": "net", "teach": "This is the number that actually moves runway."},
    ]
    return {
        "headline": "Profit is not selling price − cost price",
        "subtitle": "Revenue still pays COGS, fixed overhead, payroll fees, and tax before cash is yours.",
        "sector": agent.sector,
        "lines": lines,
        "totals": {
            "revenue": round(revenue),
            "cogs": round(cogs),
            "grossProfit": round(gross_profit),
            "opex": round(opex),
            "fixed": round(fixed),
            "payrollTax": round(payroll_tax),
            "salesTax": round(sales_tax),
            "incomeTax": round(income_tax),
            "totalOutflow": round(total_outflow),
            "net": round(net),
            "naiveTrap": round(naive_margin),
        },
        "terms": [
            {"term": "COGS", "meaning": "Cost of goods / delivery — variable cost to fulfill each sale."},
            {"term": "Fixed costs", "meaning": "Overhead that continues even on slow months (lease, insurance, baseline tools)."},
            {"term": "Burn", "meaning": "Cash leaving the company each month across OpEx + forced costs."},
            {"term": "Runway", "meaning": "Months until cash hits zero at the current net burn."},
            {"term": "Contribution", "meaning": "What’s left after variable, operating, fixed, and tax frictions."},
        ],
        "lesson": (
            f"In {agent.sector}, a beginner might celebrate ${round(revenue):,} revenue. "
            f"After COGS, fixed overhead, payroll fees, and tax, net cash is ${round(net):,}."
        ),
    }


def question_deck_for_state(agent, startup, previous_world=None):
    previous_world = previous_world or {}
    existing = previous_world.get("questionDeck")
    if existing:
        return existing
    return build_question_deck(agent.sector, agent.startup_id, simulation_month_limit(startup))


def actors_for_state(agent, previous_world=None):
    previous_world = previous_world or {}
    pools = {
        "AI": ("Northstar Ventures", "Maya Chen", "VectorPilot"),
        "Healthcare": ("Cedar Health Fund", "Dr. Rhea Kapoor", "Synapse Health"),
        "Fintech": ("Ledger Seed Partners", "Arjun Mehta", "FlowPay"),
        "Retail": ("MarketLoop Capital", "Nina Alvarez", "BrightCart"),
        "EdTech": ("Future Skills Fund", "Omar Reed", "LearnStack"),
        "Pet Care": ("Companion Angels", "Priya Nair", "Vetly"),
        "Food Services": ("Harvest Table Ventures", "Leah Moreno", "QuickPlate"),
        "Manufacturing": ("Forge Industrial Capital", "Ken Ito", "LineWorks"),
        "SaaS": ("Operator Seed Fund", "Samir Cole", "WorkGrid"),
    }
    investor, angel, competitor = pools.get(canonical_sector(agent.sector), pools["SaaS"])
    previous = previous_world.get("actors") or {}
    investor_name = (previous.get("investor") or {}).get("name") or investor
    angel_name = (previous.get("angel") or {}).get("name") or angel
    competitor_name = (previous.get("competitor") or {}).get("name") or competitor

    if agent.investor_confidence >= 70:
        investor_mood = "leaning in — wants a deeper dive"
    elif agent.investor_confidence >= 45:
        investor_mood = "watching traction closely"
    elif agent.runway < 4:
        investor_mood = "nervous about runway"
    else:
        investor_mood = "cooling off — needs proof"

    if agent.founder_credibility >= 65:
        angel_mood = "offering intros and advice"
    elif agent.morale < 40:
        angel_mood = "worried about founder load"
    else:
        angel_mood = "checking in on the team"

    if agent.competition_pressure >= 70:
        competitor_mood = "shipping loudly and poaching deals"
    elif agent.competition_pressure >= 40:
        competitor_mood = "pushing a parallel narrative"
    else:
        competitor_mood = "still quiet in your lane"

    return {
        "investor": {
            "name": investor_name,
            "mood": investor_mood,
            "signal": round(agent.investor_confidence),
            "channel": "email",
        },
        "angel": {
            "name": angel_name,
            "mood": angel_mood,
            "signal": round(agent.founder_credibility),
            "channel": "slack",
        },
        "competitor": {
            "name": competitor_name,
            "mood": competitor_mood,
            "signal": round(agent.competition_pressure),
            "channel": "market",
        },
    }


def _news_blurb(item, agent):
    sentiment = (item or {}).get("sentiment") or "neutral"
    name = getattr(agent, "name", None) or "the startup"
    if sentiment == "positive":
        return f"Operators on the floor are screenshotting this. {name}'s story just got easier to sell."
    if sentiment == "negative":
        return f"Slack lights up. Someone forwards it to the investor thread before you can frame it."
    return f"The news desk is ambient noise for now — useful color for next week's board update."


def build_office_floor(agent, actors, news, pet, market_event=None, due_consequences=None, outcome=None, ml_meta=None):
    """Compose a living office feed where engines visibly react to each other."""
    actors = actors or {}
    news = list(news or [])
    pet = pet or {}
    due_consequences = due_consequences or []
    ml_meta = ml_meta or {}
    feed = []
    ripple = {}

    def push(item, effects=None):
        feed.append(item)
        if effects:
            for key, value in effects.items():
                ripple[key] = ripple.get(key, 0) + value

    investor = actors.get("investor") or {}
    angel = actors.get("angel") or {}
    competitor = actors.get("competitor") or {}
    investor_engine = InvestorEngine()
    email = investor_engine.generate_investor_email(agent.__dict__)
    top_news = news[0] if news else None

    push({
        "id": f"ml-{agent.current_month}",
        "engine": "Sim ML",
        "channel": "model",
        "from": "Decision model",
        "title": "Month forecast locked",
        "body": (
            f"{ml_meta.get('modelType') or 'RandomForest'} scored this operating plan against "
            f"{ml_meta.get('trainedRows') or 'trained'} trajectories. Survival prior is blended into the HUD."
        ),
        "tone": "neutral",
        "timeLabel": "08:55",
    })

    if top_news:
        push({
            "id": f"news-{agent.current_month}-0",
            "engine": "News",
            "channel": "wire",
            "from": top_news.get("publication") or "Startup Wire",
            "title": top_news.get("headline") or "Market brief",
            "body": _news_blurb(top_news, agent),
            "tone": top_news.get("sentiment") or "neutral",
            "timeLabel": "09:10",
            "tag": top_news.get("category") or "market",
        })

    email_tone = email.get("sentiment") or "concerned"
    if top_news and email_tone != "positive":
        email_body = (
            f"Saw the {top_news.get('publication') or 'press'} piece — \"{(top_news.get('headline') or '')[:72]}\". "
            f"{email.get('body')}"
        )
        reacts_to = f"news-{agent.current_month}-0"
    else:
        email_body = email.get("body") or "Sending a quick pulse check on traction and burn."
        reacts_to = None

    investor_effects = {}
    if email_tone == "positive":
        investor_effects = {"investor_confidence": 1.5, "founder_stress": -1}
    elif email_tone == "negative":
        investor_effects = {"investor_confidence": -2, "founder_stress": 2.5}
    else:
        investor_effects = {"investor_confidence": -0.5, "founder_stress": 1}

    push({
        "id": f"investor-{agent.current_month}",
        "engine": "Investor",
        "channel": "email",
        "from": investor.get("name") or email.get("from") or "Lead investor",
        "title": "Investor email landed",
        "body": email_body,
        "tone": "urgent" if email_tone == "negative" else email_tone,
        "timeLabel": "09:40",
        "reactsTo": reacts_to,
        "effectHint": (
            "confidence softens" if email_tone == "negative"
            else "confidence ticks up" if email_tone == "positive"
            else "watching closely"
        ),
    }, investor_effects)

    if angel:
        if agent.morale < 45 or agent.founder_stress > 70:
            angel_body = (
                f"{angel.get('name')} DMs you: \"You're carrying too much. Want me to sit in on the next customer call "
                f"and take fundraising off your plate for a week?\""
            )
            angel_tone = "urgent"
            angel_effects = {"morale": 2, "founder_stress": -2}
        elif agent.investor_confidence >= 60:
            angel_body = (
                f"{angel.get('name')} pings the founders channel: \"I can warm-intro two operators who felt the same "
                f"wedge. Don't pitch the deck — pitch the proof.\""
            )
            angel_tone = "positive"
            angel_effects = {"founder_credibility": 1, "investor_confidence": 0.8}
        else:
            angel_body = (
                f"{angel.get('name')} checks in: \"{angel.get('mood')}. Keep me close to the retention numbers.\""
            )
            angel_tone = "neutral"
            angel_effects = {"founder_credibility": 0.4}
        push({
            "id": f"angel-{agent.current_month}",
            "engine": "Founder",
            "channel": "slack",
            "from": angel.get("name") or "Angel",
            "title": "Angel on Slack",
            "body": angel_body,
            "tone": angel_tone,
            "timeLabel": "10:15",
            "reactsTo": f"investor-{agent.current_month}",
            "effectHint": "team trust shifts",
        }, angel_effects)

    if agent.product_quality < 40 or agent.tech_debt > 55:
        push({
            "id": f"product-{agent.current_month}",
            "engine": "Product",
            "channel": "standup",
            "from": "Eng lead",
            "title": "Standup gets tense",
            "body": (
                f"Product quality sits near {round(agent.product_quality)} with tech debt at {round(agent.tech_debt)}. "
                "Engineering wants a freeze week; sales wants demos. The room splits."
            ),
            "tone": "urgent",
            "timeLabel": "10:45",
            "effectHint": "quality pressure",
        }, {"morale": -1.5, "founder_stress": 1.5, "tech_debt": 0.8})
    else:
        push({
            "id": f"product-{agent.current_month}",
            "engine": "Product",
            "channel": "standup",
            "from": "Eng lead",
            "title": "Build is shipping",
            "body": (
                f"Standup is calm. Quality ~{round(agent.product_quality)}, debt ~{round(agent.tech_debt)}. "
                "A small polish ticket lands before lunch."
            ),
            "tone": "positive",
            "timeLabel": "10:45",
        }, {"product_quality": 0.6, "morale": 0.5})

    if agent.founder_stress >= 65 or agent.runway < 5:
        push({
            "id": f"stress-{agent.current_month}",
            "engine": "Stress",
            "channel": "hallway",
            "from": "You",
            "title": "Founder stress spike",
            "body": (
                f"Stress is {round(agent.founder_stress)}/100 with ~{round(agent.runway, 1)} months runway. "
                "You skip lunch, rewrite the investor reply twice, and the team notices the vibe."
            ),
            "tone": "urgent",
            "timeLabel": "12:20",
            "reactsTo": f"investor-{agent.current_month}",
            "effectHint": "morale contagion",
        }, {"morale": -1.2, "productivity": -1})
    else:
        push({
            "id": f"stress-{agent.current_month}",
            "engine": "Stress",
            "channel": "hallway",
            "from": "Ops",
            "title": "Office finds a rhythm",
            "body": "Coffee machine chatter is normal. Someone books a Friday demo night without asking permission.",
            "tone": "positive",
            "timeLabel": "12:20",
        }, {"morale": 0.8})

    if market_event:
        push({
            "id": f"market-{agent.current_month}",
            "engine": "Market",
            "channel": "wire",
            "from": competitor.get("name") or "Market desk",
            "title": market_event.get("title") or "Market shock",
            "body": market_event.get("message") or "External pressure just moved the board.",
            "tone": "urgent",
            "timeLabel": "14:05",
            "tag": market_event.get("type") or "event",
        })
        push({
            "id": f"competitor-react-{agent.current_month}",
            "engine": "Market",
            "channel": "slack",
            "from": "Competitive intel",
            "title": f"{competitor.get('name') or 'Rival'} reacts",
            "body": f"{competitor.get('mood')}. Your sales channel starts hearing their talking points mirrored back.",
            "tone": "negative",
            "timeLabel": "14:20",
            "reactsTo": f"market-{agent.current_month}",
        }, {"competition_pressure": 1.5, "investor_confidence": -0.8})

    for index, item in enumerate(due_consequences[:2]):
        push({
            "id": f"debt-{agent.current_month}-{index}",
            "engine": "Market",
            "channel": "ops",
            "from": "Delayed risk",
            "title": item.get("type") or item.get("title") or "Consequence lands",
            "body": item.get("message") or "A choice from earlier months finally hits the P&L.",
            "tone": "urgent",
            "timeLabel": "15:10",
        })

    pet_profile = pet.get("profile") or {}
    pet_events = pet.get("events") or []
    if pet_profile:
        if pet_events:
            event = pet_events[0]
            pet_body = event.get("narrative") or f"{pet_profile.get('name') or 'Office pet'} steals the afternoon."
            pet_effects = event.get("effects") or {"morale": 1}
        else:
            pet_body = (
                f"{pet_profile.get('name') or 'Byte'} does a lap of the desks. "
                f"{pet_profile.get('personality') or 'Quiet culture glue.'}"
            )
            pet_effects = {"morale": 0.7, "founder_stress": -0.5}
        push({
            "id": f"pet-{agent.current_month}",
            "engine": "Pet",
            "channel": "hallway",
            "from": pet_profile.get("name") or "Office pet",
            "title": "Culture break",
            "body": pet_body,
            "tone": "positive",
            "timeLabel": "16:00",
            "reactsTo": f"stress-{agent.current_month}",
            "effectHint": "tiny morale lift",
        }, {k: v for k, v in pet_effects.items() if isinstance(v, (int, float))})

    if outcome and (outcome.get("narrative") or outcome.get("outcome_label")):
        push({
            "id": f"ops-{agent.current_month}",
            "engine": "Startup Agent",
            "channel": "ops",
            "from": "Ops ledger",
            "title": outcome.get("outcome_label") or "Budget resolved",
            "body": outcome.get("narrative") or "The month closes and metrics recompute.",
            "tone": "neutral",
            "timeLabel": "17:30",
        })

    for item in news[1:3]:
        push({
            "id": f"news-{agent.current_month}-{item.get('category')}",
            "engine": "News",
            "channel": "wire",
            "from": item.get("publication") or "Industry press",
            "title": item.get("headline") or "Follow-on coverage",
            "body": _news_blurb(item, agent),
            "tone": item.get("sentiment") or "neutral",
            "timeLabel": "18:05",
            "tag": item.get("category") or "market",
        })

    return {"feed": feed, "ripple": ripple}


def sanitize_allocation(allocation, agent):
    raw = {key: max(0, number((allocation or {}).get(key), 0)) for key, _ in OPERATING_CATEGORIES}
    total = sum(raw.values())
    if total > agent.cash and total > 0:
        scale = agent.cash / total
        raw = {key: round(value * scale, 2) for key, value in raw.items()}
    return raw


def ratio(amount, total):
    if total <= 0:
        return 0
    return amount / total


def allocation_effects(agent, allocation):
    """ML-primary decision outcomes with a small rule teacher blend for stability."""
    state = dict(agent.__dict__)
    try:
        effects = predict_decision_effects(state, allocation, blend_with_teacher=0.28)
        effects["_ml"] = True
    except Exception as err:
        # Transparent fallback if model artifacts are unavailable.
        total = sum(allocation.values())
        spend = max(total, 1)
        founder_share = ratio(allocation["founder_salary"], spend)
        rnd_share = ratio(allocation["rnd"], spend)
        marketing_share = ratio(allocation["marketing"], spend)
        effects = {}
        effects["product_quality"] = rnd_share * 18 - 3
        effects["tech_debt"] = -rnd_share * 10 + (5 if allocation["rnd"] < spend * 0.12 else 0)
        effects["customer_count"] = int(marketing_share * max(4, agent.customer_count * 0.35 + 12))
        effects["competition_pressure"] = marketing_share * 4
        effects["regulatory_risk"] = -ratio(allocation["compliance"], spend) * 16 + (6 if allocation["compliance"] < spend * 0.08 else 0)
        effects["investor_confidence"] = ratio(allocation["compliance"], spend) * 8 + marketing_share * 3
        effects["retention"] = ratio(allocation["clinical_ops"], spend) * 12 + ratio(allocation["cloud"], spend) * 4
        effects["revenue"] = allocation["marketing"] * 0.35 + allocation["clinical_ops"] * 0.45
        effects["morale"] = ratio(allocation["hiring"], spend) * 8 + founder_share * 4 - (3 if total > agent.burn_rate * 1.4 else 0)
        effects["founder_stress"] = -founder_share * 10 + (6 if allocation["founder_salary"] < spend * 0.05 else 0)
        effects["_ml"] = False
        effects["_mlError"] = str(err)
    total = sum(allocation.values())
    spend = max(total, 1)
    founder_share = ratio(allocation["founder_salary"], spend)
    if founder_share > 0.35:
        excess = founder_share - 0.35
        effects["product_quality"] = effects.get("product_quality", 0) - (10 + excess * 28) * 0.35
        effects["tech_debt"] = effects.get("tech_debt", 0) + (8 + excess * 25) * 0.35
        effects["customer_count"] = int(effects.get("customer_count", 0) - max(2, agent.customer_count * (0.08 + excess * 0.18)) * 0.35)
        effects["retention"] = effects.get("retention", 0) - (5 + excess * 16) * 0.35
        effects["investor_confidence"] = effects.get("investor_confidence", 0) - (10 + excess * 26) * 0.35
        effects["morale"] = effects.get("morale", 0) - (7 + excess * 18) * 0.35
        effects["reputation"] = effects.get("reputation", 0) - (3 + excess * 10) * 0.35
        effects["founder_stress"] = effects.get("founder_stress", 0) + (4 + excess * 8) * 0.35
        effects["revenue"] = effects.get("revenue", 0) - min(agent.revenue * (0.15 + excess), total * excess * 0.35) * 0.35
    build_share = ratio(
        allocation.get("rnd", 0)
        + allocation.get("marketing", 0)
        + allocation.get("clinical_ops", 0)
        + allocation.get("cloud", 0),
        spend,
    )
    if build_share < 0.35:
        gap = 0.35 - build_share
        effects["product_quality"] = effects.get("product_quality", 0) - gap * 18 * 0.35
        effects["tech_debt"] = effects.get("tech_debt", 0) + gap * 20 * 0.35
        effects["investor_confidence"] = effects.get("investor_confidence", 0) - gap * 16 * 0.35
        effects["retention"] = effects.get("retention", 0) - gap * 12 * 0.35
    agent.burn_rate = max(500, total)
    return effects


def allocation_warnings(allocation):
    total = sum(allocation.values()) or 1
    founder_share = ratio(allocation.get("founder_salary", 0), total)
    productive_share = sum(allocation.get(k, 0) for k in ["rnd", "marketing", "clinical_ops", "cloud"]) / total
    warnings = []
    if founder_share > 0.35:
        warnings.append("Founder salary dominated the budget. Investors read that as poor operating discipline, and product/growth loops lost oxygen.")
    if productive_share < 0.35:
        warnings.append("Too little went into product, growth, customer learning, or infrastructure. The company preserved comfort while starving traction.")
    if ratio(allocation.get("rnd", 0), total) < 0.10:
        warnings.append("R&D was underfunded, so product quality and technical debt worsened.")
    if ratio(allocation.get("marketing", 0), total) < 0.08:
        warnings.append("Marketing was underfunded, so customer growth slowed and the fundraising story weakened.")
    return warnings


def random_market_event(agent, allocation):
    events = [
        {
            "type": "competitor",
            "title": "Competitor Funding",
            "message": f"A rival in {agent.sector} announces a fresh round and starts courting your best prospects.",
            "effects": {"competition_pressure": 8, "investor_confidence": -4},
            "trigger": True,
        },
        {
            "type": "regulatory",
            "title": "Regulatory Draft Guidance",
            "message": "New guidance increases audit expectations for products in your category.",
            "effects": {"regulatory_risk": 7 if allocation.get("compliance", 0) < sum(allocation.values()) * 0.12 else -5, "investor_confidence": -2},
            "trigger": agent.sector in {"Healthcare", "Fintech", "AI"},
        },
        {
            "type": "team",
            "title": "Team Burnout Signal",
            "message": "A senior teammate admits the last few crunch weeks are starting to hurt.",
            "effects": {"morale": -7, "founder_stress": 6},
            "trigger": allocation.get("hiring", 0) < sum(allocation.values()) * 0.10 or agent.founder_stress > 70,
        },
        {
            "type": "governance",
            "title": "Investor Salary Concern",
            "message": "An investor notices founder pay is absorbing the operating budget while product and growth are thin.",
            "effects": {"investor_confidence": -10, "founder_credibility": -7, "reputation": -3},
            "trigger": allocation.get("founder_salary", 0) > sum(allocation.values()) * 0.40,
        },
        {
            "type": "user",
            "title": "Organic User Praise",
            "message": "A customer posts publicly that the product saved them real time this week.",
            "effects": {"customer_count": 8, "press_coverage": 6, "investor_confidence": 3},
            "trigger": agent.product_quality > 50,
        },
        {
            "type": "product",
            "title": "Reliability Incident",
            "message": "A messy edge case makes users question whether the product is ready for serious deployment.",
            "effects": {"retention": -6, "reputation": -5, "founder_stress": 5},
            "trigger": allocation.get("cloud", 0) < sum(allocation.values()) * 0.09 or agent.tech_debt > 55,
        },
    ]
    pool = [event for event in events if event["trigger"]]
    if not pool or random.random() > 0.82:
        return None
    event = random.choice(pool)
    apply_micro_effects(agent, event["effects"])
    return {k: v for k, v in event.items() if k != "trigger"}


def pending_from_allocation(agent, allocation, previous_pending=None):
    pending = [item for item in (previous_pending or []) if item.get("dueMonth", 0) > agent.current_month]
    total = sum(allocation.values()) or 1
    if ratio(allocation["compliance"], total) < 0.08:
        pending.append({
            "dueMonth": agent.current_month + random.randint(2, 4),
            "type": "compliance_debt",
            "message": "A buyer legal review blocks deployment because compliance work was delayed earlier.",
            "effects": {"regulatory_risk": 12, "investor_confidence": -8, "revenue": -2500},
        })
    if ratio(allocation["cloud"], total) < 0.08:
        pending.append({
            "dueMonth": agent.current_month + random.randint(1, 3),
            "type": "infra_debt",
            "message": "Underfunded infrastructure causes a reliability week right when usage picks up.",
            "effects": {"retention": -8, "product_quality": -6, "founder_stress": 7},
        })
    if ratio(allocation["marketing"], total) > 0.32 and ratio(allocation["rnd"], total) < 0.16:
        pending.append({
            "dueMonth": agent.current_month + random.randint(2, 3),
            "type": "leaky_growth",
            "message": "The marketing spike exposes weak onboarding. New users arrive, then drift away.",
            "effects": {"retention": -10, "churn_rate": 5, "reputation": -4},
        })
    if ratio(allocation["founder_salary"], total) > 0.35:
        pending.append({
            "dueMonth": agent.current_month + random.randint(1, 2),
            "type": "salary_overhang",
            "message": "The team and investors question why founder salary outran company-building spend.",
            "effects": {"morale": -10, "investor_confidence": -12, "founder_credibility": -8, "product_quality": -5},
        })
    return pending[-6:]


def generate_actor_offer(agent, previous_world=None):
    previous_world = previous_world or {}
    existing = previous_world.get("pendingActorOffer")
    if existing and not existing.get("resolved"):
        return existing

    investor_engine = InvestorEngine()
    confidence = agent.investor_confidence
    runway = agent.runway
    health = agent.startup_health
    salary_red_flag = (
        agent.founder_credibility < 45
        or agent.morale < 35
        or (agent.investor_confidence < 20 and agent.product_quality < 35 and agent.tech_debt > 45)
    )

    if salary_red_flag:
        return {
            "id": f"warning-{agent.current_month}-{random.randint(100, 999)}",
            "type": "warning",
            "from": "Advisor",
            "title": "Governance Warning",
            "message": "The budget pattern looks founder-first, not company-first. Fix it or funding conversations will get colder.",
            "amount": 0,
            "dilution": 0,
            "acceptLabel": "Commit to leaner founder pay",
            "declineLabel": "Ignore warning",
        }

    if confidence >= 48 and health >= 40 and random.random() < 0.48:
        round_result = investor_engine.simulate_funding_round(agent.__dict__, max(0.25, agent.founder_credibility / 100))
        if round_result.get("success"):
            amount = max(25000, round_result.get("amount", 0))
            dilution = min(22, max(4, round(amount / max(agent.valuation, 250000) * 100, 1)))
            email = round_result.get("investor_email") or {}
            return {
                "id": f"offer-{agent.current_month}-{random.randint(100, 999)}",
                "type": "investment",
                "from": round_result.get("investor_name") or email.get("from") or "Seed investor",
                "title": "Investment Offer",
                "message": email.get("body") or round_result.get("narrative"),
                "amount": round(amount),
                "dilution": dilution,
                "acceptLabel": f"Accept ${round(amount):,}",
                "declineLabel": "Decline terms",
            }

    if confidence >= 35 and random.random() < 0.28:
        email = investor_engine.generate_investor_email(agent.__dict__)
        return {
            "id": f"note-{agent.current_month}-{random.randint(100, 999)}",
            "type": "checkin",
            "from": email.get("from") or "Seed investor",
            "title": "Investor check-in",
            "message": email.get("body") or "Can we get a tighter update on burn, retention, and next proof point?",
            "amount": 0,
            "dilution": 0,
            "acceptLabel": "Send a crisp update",
            "declineLabel": "Defer until next month",
        }

    if runway < 4 and random.random() < 0.55:
        amount = max(10000, round(min(agent.burn_rate * 2.5, 150000) / 5000) * 5000)
        dilution = min(30, max(8, round(amount / max(agent.valuation * 0.65, 100000) * 100, 1)))
        return {
            "id": f"bridge-{agent.current_month}-{random.randint(100, 999)}",
            "type": "bridge",
            "from": "Emergency Angel",
            "title": "Bridge Money Offer",
            "message": "I can wire a small bridge, but the terms are expensive because runway is tight.",
            "amount": amount,
            "dilution": dilution,
            "acceptLabel": f"Accept bridge",
            "declineLabel": "Stay independent",
        }

    return None


def apply_actor_decision(agent, offer, decision):
    if not offer or not decision:
        return None
    action = safe_text(decision.get("action")).lower()
    if action not in {"accept", "decline"}:
        return None
    if offer.get("type") in {"investment", "bridge"}:
        if action == "accept":
            apply_micro_effects(agent, {
                "cash": number(offer.get("amount"), 0),
                "funding": number(offer.get("amount"), 0),
                "dilution": number(offer.get("dilution"), 0),
                "investor_confidence": 8,
                "founder_stress": -6,
            })
            return f"Accepted {offer.get('title', 'offer')} from {offer.get('from')}: +${round(number(offer.get('amount'), 0)):,}, {offer.get('dilution')}% dilution."
        apply_micro_effects(agent, {"investor_confidence": -3, "founder_credibility": 2, "founder_stress": 3})
        return f"Declined {offer.get('title', 'offer')} from {offer.get('from')}. You kept equity but added runway pressure."
    if offer.get("type") == "warning":
        if action == "accept":
            apply_micro_effects(agent, {"founder_credibility": 8, "investor_confidence": 5, "founder_stress": 4})
            return "Accepted the governance warning. Investors regained some trust, but the founder feels the constraint."
        apply_micro_effects(agent, {"founder_credibility": -8, "investor_confidence": -8, "morale": -5})
        return "Ignored the governance warning. The agent network now treats founder discipline as a risk."
    if offer.get("type") == "checkin":
        if action == "accept":
            apply_micro_effects(agent, {"investor_confidence": 3, "founder_credibility": 2, "founder_stress": 1})
            return f"Sent a crisp update to {offer.get('from')}. The relationship warms a notch."
        apply_micro_effects(agent, {"investor_confidence": -2, "founder_stress": -1})
        return f"Deferred the check-in with {offer.get('from')}. You bought calm today and skepticism tomorrow."
    return None


def apply_due_consequences(agent, pending):
    due = []
    remaining = []
    for item in pending or []:
        if item.get("dueMonth", 0) <= agent.current_month:
            due.append(item)
            apply_micro_effects(agent, item.get("effects") or {})
        else:
            remaining.append(item)
    return due, remaining


def operating_analysis(allocation, market_event=None, due=None):
    total = sum(allocation.values()) or 1
    high = max(allocation.items(), key=lambda item: item[1])[0]
    low = min(allocation.items(), key=lambda item: item[1])[0]
    labels = dict(OPERATING_CATEGORIES)
    founder_share = ratio(allocation.get("founder_salary", 0), total)
    positives = {
        "rnd": "You poured fuel on the core product. Technical debt shrank, and power users noticed the speed.",
        "marketing": "You bought pure acquisition momentum. The market is talking about you, and top-of-funnel is buzzing.",
        "compliance": "You bulletproofed the foundation. Enterprise procurement is suddenly answering your emails.",
        "clinical_ops": "You hand-held the users. Churn dropped, and they actually understand the workflow now.",
        "hiring": "You added serious muscle to the team. Capacity is up, and burnout risk just plummeted.",
        "cloud": "You bought peace of mind. Uptime is flawless, and the user experience feels instantaneous.",
        "founder_salary": (
            "You paid yourself heavily. Rent is covered, but investors read founder-first budgets as weak operating discipline — "
            "and stress still rises if product, retention, and runway keep rotting."
            if founder_share > 0.35
            else "You paid yourself a sane amount. Personal runway helps, but it does not replace team capacity or product quality."
        ),
    }
    sacrifices = {
        "rnd": "You starved engineering. You might ship this month, but technical debt is silently compounding into a future crisis.",
        "marketing": "You went completely dark. Your product might be great, but nobody knows you exist right now.",
        "compliance": "You moved fast and broke things. Expect a brutal regulatory or procurement wall to hit you soon.",
        "clinical_ops": "You abandoned the users. The product is confusing, and they are silently churning out the back door.",
        "hiring": "You ran the team ragged. Burn is lean, but morale is breaking and capacity is completely redlined.",
        "cloud": "You cheaped out on infrastructure. Growth is starting to feel like a liability as the servers strain.",
        "founder_salary": "You chose the startup over yourself. Cash is saved, but unpaid founder stress compounds into burnout risk.",
    }
    high_note = positives[high]
    if high == "founder_salary" and founder_share > 0.35:
        high_note = positives["founder_salary"]
    tradeoffs = [
        f"Highest allocation: {labels.get(high, high)} at {round(ratio(allocation[high], total) * 100)}%. {high_note}",
        f"Lowest allocation: {labels.get(low, low)} at {round(ratio(allocation[low], total) * 100)}%. {sacrifices[low]}",
    ]
    if market_event:
        tradeoffs.append(f"External shock: {market_event['title']}. {market_event['message']}")
    for item in due or []:
        tradeoffs.append(f"Delayed consequence: {item.get('message')}")
    return {
        "beginnerChoice": "Rookie founders optimize one vanity metric and completely miss the structural decay happening underneath it.",
        "smartChoice": "Veterans play the entire board: managing the brutal tradeoff loops between growth, trust, runway, and team sanity.",
        "why": "This month was a collision of resource scarcity, external shocks, and the delayed consequences of your past decisions.",
        "tradeoffs": tradeoffs,
    }


def explain_failure(status, agent, visible, history=None, capital=None, pnl=None):
    """Causal autopsy so shutdowns teach, instead of feeling random."""
    if status in {None, "alive", "completed"}:
        return None
    history = history or []
    capital = capital or {}
    pnl = pnl or {}
    stress = round(number(getattr(agent, "founder_stress", 0)))
    morale = round(number(getattr(agent, "morale", 0)))
    retention = round(number(visible.get("retention"), getattr(agent, "retention", 0)))
    tech_debt = round(number(visible.get("technicalDebt"), getattr(agent, "tech_debt", 0)))
    cash = round(number(visible.get("cash"), getattr(agent, "cash", 0)))
    runway = visible.get("runwayMonths", getattr(agent, "runway", 0))
    investor = round(number(visible.get("investorInterest"), getattr(agent, "investor_confidence", 0)))

    causes = {
        "dead_burnout": {
            "title": "Founder burnout shutdown",
            "headline": "The company still had some cash, but the founder hit a hard stop.",
            "mechanism": (
                "Burnout is a failure condition of its own. Paying yourself more can reduce personal panic briefly, "
                "but it cannot offset collapsing retention, rising tech debt, investor silence, and endless firefighting."
            ),
        },
        "dead_cash": {
            "title": "Ran out of money",
            "headline": "Cash hit zero before revenue could cover burn.",
            "mechanism": (
                "Runway is net of COGS, fixed overhead, payroll fees, tax, and OpEx — not selling price minus cost price. "
                "When outflow stays above contribution, the company dies even if the idea still sounds good."
            ),
        },
        "dead_morale": {
            "title": "Team dissolved",
            "headline": "Morale collapsed and the team could not hold together.",
            "mechanism": "Under-hiring, founder stress contagion, and reliability hits turn a small team into an empty office.",
        },
    }
    pack = causes.get(status) or {
        "title": status.replace("_", " ").title(),
        "headline": "The simulation hit a hard failure condition.",
        "mechanism": "Multiple systems degraded at once until the company could not continue.",
    }

    chain = []
    if status == "dead_burnout" and cash > 0:
        chain.append(
            f"Cash remaining (${cash:,}) does not prevent a burnout ending — the founder broke before the bank account did."
        )
    if stress >= 85:
        chain.append(f"Founder stress peaked at {stress}/100.")
    if morale <= 35:
        chain.append(f"Team morale fell to {morale}/100.")
    if retention <= 25:
        chain.append(f"Retention cratered to {retention}% — users were not pulling the product forward.")
    if tech_debt >= 70:
        chain.append(f"Tech debt hit {tech_debt}/100, so every fix created two more fires.")
    if investor <= 15:
        chain.append("Investor interest went to near-zero, so fundraising could not rescue the month.")
    if number(runway) < 1:
        chain.append(f"Runway was only {runway} months — every shock felt existential.")
    if capital.get("severity") in {"warn", "high", "critical"}:
        chain.append(capital.get("message") or "Starting capital was thin for this sector.")
    if not chain:
        chain.append("Pressure accumulated across cash, product, and people until a hard stop triggered.")

    lessons = []
    if status == "dead_burnout":
        lessons.extend([
            "Delegate or hire before stress crosses ~70. Founder heroics do not scale.",
            "A high founder salary with weak product/retention still reads as poor discipline to investors.",
            "Protect focus time: reliability debt and competitor shocks compound stress fastest.",
        ])
    elif status == "dead_cash":
        lessons.extend([
            "Keep ≥6 months runway before aggressive growth spends.",
            "Model forced costs (COGS, fixed overhead, tax) before celebrating revenue.",
            "Fundraise from strength — not in the final 30 days of cash.",
        ])
    else:
        lessons.extend([
            "Watch morale and capacity as leading indicators, not lagging vanity metrics.",
            "Balance acquisition with retention ops so growth does not empty the bucket.",
        ])

    recent = []
    for item in history[-3:]:
        if item.get("outcome"):
            recent.append(item["outcome"])

    return {
        "status": status,
        "title": pack["title"],
        "headline": pack["headline"],
        "mechanism": pack["mechanism"],
        "chain": chain[:6],
        "lessons": lessons[:4],
        "recentPressure": recent,
        "metrics": {
            "cash": cash,
            "runwayMonths": runway,
            "stress": stress,
            "morale": morale,
            "retention": retention,
            "techDebt": tech_debt,
            "investorInterest": investor,
            "netCash": (pnl.get("totals") or {}).get("net"),
        },
    }


def operating_analysis_with_question(allocation, question_result=None, market_event=None, due=None):
    lesson = operating_analysis(allocation, market_event, due)
    if question_result:
        lesson["tradeoffs"].insert(
            0,
            f"Strategic answer: {question_result.get('label')}. {question_result.get('description')} Skill tested: {question_result.get('skill')}."
        )
        lesson["why"] = f"{lesson['why']} The strategic question added sector-specific judgment on {question_result.get('skill')}."
    return lesson


def apply_micro_effects(agent, effects):
    if not effects:
        return
    engine = SimulationEngine(agent)
    engine._apply_effects(effects)
    agent.recompute_derived()


def enrich_world(agent, previous=None):
    previous = previous or {}
    news_engine = NewsEngine()
    pet_engine = PetEngine()
    previous_pet = previous.get("pet") or {}
    profile = previous_pet.get("profile")
    if profile:
        pet_engine.adopt_pet(profile.get("name"))
    else:
        profile = pet_engine.adopt_pet()
        apply_micro_effects(agent, {"morale": profile.get("morale_bonus", 0)})

    pet_event = pet_engine.monthly_pet_event(agent.__dict__)
    culture_event = pet_engine.monthly_culture_event(agent.__dict__)
    for event in [pet_event, culture_event]:
        if event:
            apply_micro_effects(agent, event.get("effects") or {})

    news_feed = news_engine.generate_news_feed(agent.__dict__, count=3)
    for item in news_feed:
        item["blurb"] = _news_blurb(item, agent)
        item["impact"] = (
            "helps fundraising narrative" if item.get("sentiment") == "positive"
            else "spooks the investor thread" if item.get("sentiment") == "negative"
            else "ambient market color"
        )
    return {
        "news": news_feed,
        "pet": {
            "profile": profile,
            "status": pet_engine.pet_status(),
            "events": [event for event in [pet_event, culture_event] if event],
        },
    }


def normalize_choices(scenario):
    choices = playable_choices(scenario)
    ids = ["A", "B", "C", "D"]
    normalized = []
    for index, choice in enumerate(choices[:4]):
        normalized.append({
            "id": ids[index],
            "key": choice.get("key", ids[index]),
            "label": choice.get("label", f"Option {ids[index]}"),
            "description": describe_choice(choice),
            "type": choice.get("type", "decision"),
        })
    return normalized


def playable_choices(scenario):
    choices = list(scenario.get("choices") or [])
    sector = scenario.get("sector") or "AI"
    bank = SECTOR_DECISION_BANK.get(sector) or SECTOR_DECISION_BANK["AI"]
    fallback_templates = bank["choices"]
    existing = {choice.get("key") for choice in choices}
    for key, label, choice_type, good_effects, drag_effects, good_text, drag_text in fallback_templates:
        if len(choices) >= 4:
            break
        if key in existing:
            continue
        choices.append({
            "key": key,
            "label": label,
            "type": choice_type,
            "outcomes": [
                {
                    "label": "Signal improves",
                    "weight": 0.56,
                    "sentiment": "positive",
                    "effects": good_effects,
                    "narrative": good_text,
                },
                {
                    "label": "Tradeoff appears",
                    "weight": 0.44,
                    "sentiment": "neutral",
                    "effects": drag_effects,
                    "narrative": drag_text,
                },
            ],
        })
    return choices[:4]


def playable_scenario(scenario):
    return {**(scenario or {}), "choices": playable_choices(scenario or {})}


def describe_choice(choice):
    outcomes = choice.get("outcomes") or []
    positive = next((o for o in outcomes if o.get("sentiment") == "positive"), None)
    if positive:
        return positive.get("narrative", "")[:150]
    return safe_text(choice.get("description"), f"A {choice.get('type', 'strategic')} decision with probabilistic consequences.")


def scenario_to_round(scenario, agent):
    return {
        "month": agent.current_month,
        "stage": agent.stage,
        "title": scenario.get("title", "Founder Decision"),
        "narrative": scenario.get("narrative", "The next move changes your runway, team, and market signal."),
        "randomEvent": scenario.get("sector_note") or scenario.get("triggered_by", ""),
        "events": [scenario.get("narrative", ""), scenario.get("sector_note", "")],
        "choices": normalize_choices(scenario),
    }


def chart_point(label, visible, previous=None):
    previous = previous or {}
    labels = list(previous.get("labels") or [])
    users = list(previous.get("users") or [])
    revenue = list(previous.get("revenue") or [])
    runway = list(previous.get("runway") or [])
    health = list(previous.get("health") or [])
    equity = list(previous.get("equity") or [])
    point = {
        "users": visible["users"],
        "revenue": visible["revenue"],
        "runway": visible["runwayMonths"] if visible["runwayMonths"] < 900 else 24,
        "health": visible["healthScore"],
        "equity": visible["equityLeft"],
    }
    if labels and labels[-1] == label:
        users[-1] = point["users"]
        revenue[-1] = point["revenue"]
        runway[-1] = point["runway"]
        health[-1] = point["health"]
        equity[-1] = point["equity"]
    else:
        labels.append(label)
        users.append(point["users"])
        revenue.append(point["revenue"])
        runway.append(point["runway"])
        health.append(point["health"])
        equity.append(point["equity"])
    return {
        "labels": labels[-10:],
        "users": users[-10:],
        "revenue": revenue[-10:],
        "runway": runway[-10:],
        "health": health[-10:],
        "equity": equity[-10:],
    }


def lesson_from_outcome(outcome=None):
    if not outcome:
        return {
            "beginnerChoice": "Rookies chase shiny visible progress while the underlying engine quietly dies.",
            "smartChoice": "Veterans relentlessly monitor the actual constraints: runway, team trust, and hard customer proof.",
            "why": "A decision can spike your vanity metrics while silently destroying your optionality. You have to watch the whole system.",
        }
    if outcome.get("lesson"):
        return outcome["lesson"]
    return {
        "beginnerChoice": "Rookies judge a choice purely by the immediate dopamine hit of the outcome.",
        "smartChoice": "Veterans evaluate every move by asking what it did to their future optionality and leverage.",
        "why": outcome.get("narrative", "Every decision permanently alters the state of the board. You are playing the long game."),
    }


def package_output(agent, scenario, founder, startup, history=None, previous_chart=None, outcome=None, status="alive", previous_world=None, pending=None, market_event=None, due_consequences=None, actor_note=None, force_actor_offer=False):
    engine = SimulationEngine(agent)
    scenario = playable_scenario(scenario or {})
    world = enrich_world(agent, previous_world)
    question_deck = question_deck_for_state(agent, startup, previous_world)
    strategic_question = question_for_month(question_deck, max(agent.current_month, 1))
    actors = actors_for_state(agent, previous_world)
    risk = engine.prob.compute_risk_score(agent.__dict__)
    survival = engine.prob.survival_probability(agent.__dict__)
    ml_survival = None
    try:
        ml_survival = predict_survival_probability(agent.__dict__)
    except Exception:
        ml_survival = None
    if ml_survival is not None:
        # Blend ProbabilityEngine survival with historical ML prior.
        survival = round(0.65 * float(survival) + 0.35 * float(ml_survival), 4)
    visible = visible_from_agent(agent, risk, survival)
    try:
        ml_meta = model_info()
    except Exception as err:
        ml_meta = {"error": str(err)}
    round_data = scenario_to_round(scenario or {}, agent)
    ended = status != "alive"
    if status == "completed":
        round_data["choices"] = []
        round_data["title"] = "Simulation Complete"
        round_data["narrative"] = f"You reached Month {agent.current_month}. This run is capped at {simulation_month_limit(startup)} months."
    elif ended:
        round_data["choices"] = []
        round_data["title"] = "Startup Shut Down"
        round_data["narrative"] = f"The company could not continue past Month {agent.current_month} ({status.replace('_', ' ')})."
    office = build_office_floor(
        agent,
        actors,
        world.get("news"),
        world.get("pet"),
        market_event=market_event,
        due_consequences=due_consequences,
        outcome=outcome,
        ml_meta=ml_meta,
    )
    if office.get("ripple") and status == "alive":
        apply_micro_effects(agent, office["ripple"])
        # Refresh derived vitals after office-floor ripples.
        risk = engine.prob.compute_risk_score(agent.__dict__)
        survival = engine.prob.survival_probability(agent.__dict__)
        if ml_survival is not None:
            survival = round(0.65 * float(survival) + 0.35 * float(ml_survival), 4)
        visible = visible_from_agent(agent, risk, survival)
        actors = actors_for_state(agent, {"actors": actors})

    budget = default_operating_budget(agent)
    projected_alloc = {item["key"]: item["amount"] for item in budget["categories"]}
    pnl = (outcome or {}).get("pnl") if isinstance(outcome, dict) and outcome.get("pnl") else compute_monthly_pnl(agent, projected_alloc)
    capital = (outcome or {}).get("capitalReality") if isinstance(outcome, dict) and outcome.get("capitalReality") else capital_reality_check(agent, startup)

    # Inject a finance-desk beat so cost education shows up on the office floor.
    finance_beat = {
        "id": f"finance-{agent.current_month}",
        "engine": "Finance",
        "channel": "ops",
        "from": "Finance desk",
        "title": "True cost stack posted",
        "body": pnl.get("lesson") or "OpEx is only one layer. COGS, fixed overhead, and tax still clear cash.",
        "tone": "urgent" if pnl.get("totals", {}).get("net", 0) < 0 else "neutral",
        "timeLabel": "11:05",
        "effectHint": "runway uses net cash, not revenue",
        "tag": "pnl",
    }
    if capital.get("severity") in {"warn", "high", "critical"}:
        finance_beat["body"] = f"{capital.get('message')} {finance_beat['body']}"
        finance_beat["tone"] = "urgent"
    office_feed = list(office.get("feed") or [])
    insert_at = 3 if len(office_feed) >= 3 else len(office_feed)
    office_feed.insert(insert_at, finance_beat)

    chart = chart_point(f"Month {agent.current_month}", visible, previous_chart)
    autopsy = explain_failure(status, agent, visible, history=history, capital=capital, pnl=pnl) if ended else None
    summary = build_summary(agent, visible, outcome, status, autopsy=autopsy)
    actor_offer = None if actor_note else generate_actor_offer(agent, previous_world)
    if ended and not force_actor_offer:
        actor_offer = None
    lesson = lesson_from_outcome(outcome)
    if isinstance(lesson, dict):
        tradeoffs = list(lesson.get("tradeoffs") or [])
        tradeoffs.insert(0, pnl.get("lesson"))
        if capital.get("severity") in {"warn", "high", "critical"}:
            tradeoffs.insert(0, capital.get("message"))
        if autopsy:
            tradeoffs = list(autopsy.get("chain") or []) + tradeoffs
            lesson["beginnerChoice"] = "Rookies treat salary or one metric as the fix. Veterans watch stress, retention, debt, and runway as one system."
            lesson["smartChoice"] = autopsy.get("mechanism")
            lesson["why"] = autopsy.get("headline")
        lesson["tradeoffs"] = [item for item in tradeoffs if item][:10]
        lesson.setdefault("why", pnl.get("headline"))
    report = None
    if ended:
        report = final_report(agent, history or [], startup, question_deck)
        if isinstance(report, dict):
            report["autopsy"] = autopsy
            report["summary"] = summary
            if autopsy and autopsy.get("lessons"):
                skills = list(report.get("skillsToLearn") or [])
                for tip in autopsy["lessons"]:
                    if tip not in skills:
                        skills.insert(0, tip)
                report["skillsToLearn"] = skills[:6]
    return {
        "summary": summary,
        "patternMatch": pattern_match(agent, visible, autopsy=autopsy),
        "founder": founder,
        "startup": startup,
        "visible": visible,
        "hidden": hidden_from_agent(agent),
        "topMetrics": {
            "survivabilityScore": visible["survivalProbability"],
            "fundingLikelihood": visible["investorInterest"],
            "marketFitScore": round((visible["retention"] + visible["growth"]) / 2),
            "burnRunway": "24+ months" if visible.get("runwayCapped") else f"{visible['runwayMonths']} months",
        },
        "round": round_data,
        "lesson": lesson,
        "chartData": chart,
        "history": history or [],
        "timeline": [{
            "period": f"Month {agent.current_month}",
            "title": round_data["title"],
            "narrative": round_data["narrative"],
            "metrics": {
                "users": f"{visible['users']:,} users",
                "revenue": f"${visible['revenue']:,}",
                "retention": f"{visible['retention']}%",
                "keyEvent": round_data.get("randomEvent", ""),
            },
        }],
        "modelState": agent.to_dict(),
        "modelScenario": scenario,
        "operatingBudget": budget,
        "pnl": pnl,
        "capitalReality": capital,
        "failureAutopsy": autopsy,
        "strategicQuestion": None if ended else strategic_question,
        "questionDeck": question_deck,
        "actors": actors,
        "pendingConsequences": pending if pending is not None else (previous_world or {}).get("pendingConsequences", []),
        "marketEvent": market_event,
        "dueConsequences": due_consequences or [],
        "pendingActorOffer": actor_offer,
        "actorNote": actor_note,
        "countdownSeconds": 15,
        "news": world["news"],
        "pet": world["pet"],
        "officeFloor": office_feed,
        "officeRipple": office.get("ripple") or {},
        "maxMonths": simulation_month_limit(startup),
        "engine": "python-sim-ml-random-forest",
        "ml": {
            **ml_meta,
            "decisionModel": "MultiOutput RandomForestRegressor",
            "survivalPrior": "GradientBoostingClassifier" if ml_survival is not None else None,
            "decisionBlendTeacher": 0.28,
            "survivalBlendMl": 0.35 if ml_survival is not None else 0.0,
        },
        "status": status,
        "finalReport": report,
    }


def build_summary(agent, visible, outcome, status, autopsy=None):
    if status != "alive":
        if status == "completed":
            return f"Simulation complete at Month {agent.current_month}. You stayed inside the selected run length and ended with ${visible['cash']:,}, {visible['runwayMonths']}{'+' if visible.get('runwayCapped') else ''} months runway, and {visible['users']:,} users."
        if autopsy:
            return f"{autopsy.get('headline')} {autopsy.get('mechanism')}"
        return f"The model marked this startup as {status.replace('_', ' ')}. Cash, morale, and stress pushed the company past a failure condition."
    if outcome:
        return f"{outcome.get('narrative', outcome.get('label', 'Decision applied'))} You now have ${visible['cash']:,}, {visible['runwayMonths']}{'+' if visible.get('runwayCapped') else ''} months runway, and {visible['users']:,} users."
    return f"Your {agent.sector} startup begins with ${visible['cash']:,}, {visible['runwayMonths']}{'+' if visible.get('runwayCapped') else ''} months runway, {visible['users']:,} early users, and {visible['healthScore']}/100 health."


def pattern_match(agent, visible, autopsy=None):
    if autopsy:
        chain = autopsy.get("chain") or []
        tip = chain[0] if chain else autopsy.get("headline")
        return f"{autopsy.get('title')}: {tip}"
    if visible["runwayMonths"] <= 3:
        return "You are playing the classic 'default dead' survival game. If you don't find a wedge before the cash burns out, this company dies."
    if visible["technicalDebt"] > 60:
        return "You're a classic feature factory. You gained early users, but the system is a house of cards waiting to collapse."
    if visible["investorInterest"] > 65:
        return "You're entering the breakout phase. Your narrative and traction are compounding, and investors can smell the momentum."
    return "You're in the messy middle: fragile runway, tiny signals, and a desperate need for undeniable customer proof."


def start(payload):
    founder = payload.get("founder") or {}
    startup = payload.get("startup") or {}
    agent = build_agent(founder, startup)
    engine = SimulationEngine(agent)
    agent.current_month = 1
    scenario = engine.scenario_eng.pick_scenario(agent)
    return package_output(agent, scenario, founder, startup, status="alive")


def decision(payload):
    state = payload.get("state") or {}
    choice_id = safe_text(payload.get("choiceId"))
    allocation_payload = payload.get("allocation") or {}
    strategic_answer = safe_text(payload.get("strategicAnswer"))
    actor_decision = payload.get("actorDecision") or {}
    agent = StartupAgent.from_dict(state.get("modelState") or {})
    scenario = state.get("modelScenario") or {}
    scenario = playable_scenario(scenario)
    engine = SimulationEngine(agent)
    requested_total = sum(max(0, number((allocation_payload or {}).get(key), 0)) for key, _ in OPERATING_CATEGORIES)
    allocation = sanitize_allocation(allocation_payload, agent)
    if not any(allocation.values()):
        allocation = {item["key"]: item["amount"] for item in default_operating_budget(agent)["categories"]}

    effects = allocation_effects(agent, allocation)
    apply_micro_effects(agent, effects)
    question_result = resolve_question(state.get("strategicQuestion"), strategic_answer)
    if question_result:
        apply_micro_effects(agent, question_result.get("effects") or {})
    actor_note = apply_actor_decision(agent, state.get("pendingActorOffer"), actor_decision)
    due, remaining_pending = apply_due_consequences(agent, state.get("pendingConsequences") or [])
    market_event = random_market_event(agent, allocation)
    pending = pending_from_allocation(agent, allocation, remaining_pending)
    total_spend = round(sum(allocation.values()))
    pnl = compute_monthly_pnl(agent, allocation)
    # Burn must include forced costs so cash reflects tax/fixed/COGS, not only the slider mix.
    agent.burn_rate = max(500.0, float(pnl["totals"]["totalOutflow"]))
    capital = capital_reality_check(agent, state.get("startup") or {})
    resolved = {
        "status": "resolved",
        "choice_made": "operating_budget",
        "outcome_label": "Operating budget submitted",
        "narrative": (
            f"You allocated ${total_spend:,} of discretionary OpEx. "
            f"The month still charges COGS, fixed overhead, payroll fees, and tax — "
            f"net cash move about ${pnl['totals']['net']:,} before growth noise."
        ),
        "effects_applied": effects,
        "lesson": operating_analysis_with_question(allocation, question_result, market_event, due),
        "pnl": pnl,
        "capitalReality": capital,
    }
    warnings = allocation_warnings(allocation)
    if requested_total > total_spend:
        warnings.insert(0, f"Requested spend was ${round(requested_total):,}, but only ${total_spend:,} could be used because cash was limited.")
    if capital.get("severity") in {"warn", "high", "critical"}:
        warnings.insert(0, capital["message"])
    warnings.append(pnl["lesson"])
    if pnl["totals"]["incomeTax"] > 0:
        warnings.append(
            f"Contribution turned positive, so income tax (~${pnl['totals']['incomeTax']:,}) appears. "
            "Profitability is a stack, not selling price minus cost price."
        )
    if warnings:
        resolved["lesson"]["tradeoffs"] = warnings + resolved["lesson"].get("tradeoffs", [])
        resolved["narrative"] = f"{resolved['narrative']} {warnings[0]}"
    if actor_note:
        resolved["lesson"]["tradeoffs"].insert(0, actor_note)
    history = list(state.get("history") or [])
    history.append({
        "month": agent.current_month,
        "choice": f"{question_result.get('label') if question_result else 'Operating budget'} + ${total_spend:,}",
        "outcome": resolved.get("narrative", resolved.get("outcome_label", "")),
        "question": (state.get("strategicQuestion") or {}).get("prompt", ""),
        "skill": question_result.get("skill") if question_result else "",
        "marketEvent": market_event.get("title") if market_event else "",
        "actorNote": actor_note or "",
    })
    max_months = simulation_month_limit(state.get("startup") or {})
    completed_run = agent.current_month >= max_months
    tick = engine.tick()
    status = tick.get("status", "alive")
    if completed_run and status == "alive":
        agent.current_month = max_months
        return package_output(
            agent,
            {},
            state.get("founder") or {},
            state.get("startup") or {},
            history=history[-8:],
            previous_chart=state.get("chartData") or {},
            outcome=resolved,
            status="completed",
            previous_world=state,
            pending=pending,
            market_event=market_event,
            due_consequences=due,
            actor_note=actor_note,
            force_actor_offer=True,
        )
    next_scenario = tick.get("scenario") or resolved.get("cascade") or {}
    return package_output(
        agent,
        next_scenario,
        state.get("founder") or {},
        state.get("startup") or {},
        history=history[-8:],
        previous_chart=state.get("chartData") or {},
        outcome=resolved,
        status=status,
        previous_world=state,
        pending=pending,
        market_event=market_event,
        due_consequences=due,
        actor_note=actor_note,
    )


def main():
    payload = json.loads(sys.stdin.read() or "{}")
    action = payload.get("action", "start")
    output = decision(payload) if action == "decision" else start(payload)
    print(json.dumps(output))


if __name__ == "__main__":
    main()
