import { PARTNER_ROLE_ID as id, type PartnerRole } from "./contracts";
import { AI_ROLE_REGISTRY } from "./roles";

// Intent names are independent of durable conversation IDs.
const intents = [
  ["Assistant", id.actionPartner, /\b(write|rewrite|draft|translate|polish|summari[sz]e|proofread|compose|email|edit|rephrase)\b|写信|起草|润色|翻译|改写|总结|帮我写|整理/iu],
  ["Auditor", id.evaluator, /\b(audit|check|review|verify|assess|evaluate|risks?|pitfalls?|errors?)\b|审计|检查|评估|风险|审核|复核|漏洞/iu],
  ["Pilot", id.advisor, /\b(strateg\w*|decid\w*|decision|choose|should i|trade-?offs?|compare options|weigh|tradeoffs)\b|战略|决策|选择|取舍|该不该|是否应该/iu],
  ["Coach", id.guide, /\b(learn\w*|coach\w*|habits?|practice|motivation|improve my|personal growth)\b|学习|成长|习惯|练习|自律|提升自己/iu],
  ["Knowledge Partner", id.knowledgePartner, /\b(research|explain|knowledge|what is|what are|how does|evidence|definition)\b|研究|解释|知识|介绍一下|原理|是什么|科普|调研/iu],
  ["Planner", id.planner, /\b(plan(?:ning)?|schedule|calendar|timeline|milestones?|itinerary|deadlines?|prioriti[sz]e)\b|计划|规划|安排|排期|明天.*有空|时间表|日程|行程|截止/iu],
] as const;

export function routeRoles(message: string, previous?: string): PartnerRole[] {
  const matches = intents
    .map(([, role, pattern]) => ({ role, position: message.search(pattern) }))
    .filter(match => match.position >= 0)
    .sort((a, b) => a.position - b.position);
  if (!matches.length) {
    if (previous && /^(continue|go on|more|what next|tell me more|继续|然后呢|详细点)[.!?。？！\s]*$/i.test(message.trim())) {
      return routeRoles(previous);
    }
    return [id.actionPartner];
  }
  const combine = /\b(and|then|also|plus|with)\b|[;；]|并|以及|同时|然后|再|兼顾/iu.test(message);
  return matches.slice(0, combine ? 2 : 1).map(match => match.role);
}

export function partnerInstructions(roles: PartnerRole[], structured: boolean) {
  const perspectives = roles.map(role => {
    const definition = AI_ROLE_REGISTRY[role];
    const intent = intents.find(([, key]) => key === role)?.[0];
    const guidance = role === id.actionPartner
      ? "Handle everyday requests directly. For writing or translation, supply the requested text."
      : role === id.guide ? "Support learning and personal growth with specific feedback and practice."
      : role === id.evaluator ? "Check for errors, risks and missing evidence." : "";
    const prompt = structured && role === roles[0] ? definition.systemPrompt
      : [definition.mission, definition.framework, definition.tone].join(" ");
    return `Internal perspective (${intent}): ${prompt} ${guidance}`;
  });
  return [...perspectives,
    "Use these perspectives privately. Speak only as AIASK, the user's AI Partner. Synthesize one coherent answer, resolving trade-offs. Never announce personas, routing or role names. Follow the requested response format and authorization boundaries.",
  ].join(" ");
}
