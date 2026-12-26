import { model, modelInput, selectedTool, toolName, type Tool } from "./model";

// Local classifier used when no provider is configured or the provider fails.
const examples: Record<Tool, string[]> = {
  get_order: [
    "where is my order",
    "track my meal",
    "where is my rider",
    "has it arrived",
    "what is my delivery status",
    "when will my food arrive",
    "how far away is the driver",
    "eta time how long until it gets here",
    "is it ready yet",
    "is my pizza out for delivery",
    "show order location",
  ],
  explain_delay: [
    "why is my order late",
    "why is it late",
    "what is the cause of the delay",
    "why is my food taking so long",
    "held up",
    "what happened to the driver",
    "where is the holdup",
    "why am i still waiting",
    "why has it been delayed",
    "it is overdue",
    "what is wrong",
    "late delivery reason",
  ],
};
const words = (s: string) => s.toLowerCase().match(/[a-z]+/g) || [];
const classes = Object.entries(examples).map(([name, samples]) => {
  const tokens = words(samples.join(" ")),
    freq = new Map<string, number>();
  tokens.forEach((t) => freq.set(t, (freq.get(t) || 0) + 1));
  return { tool: name as Tool, tokens, freq };
});
const vocab = new Set(classes.flatMap((c) => c.tokens));
async function remoteTool(question: string): Promise<Tool | null> {
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.WORKERS_AI_TOKEN;
  const direct = !!(account && /^[a-f0-9]{32}$/i.test(account) && token);
  const url = direct
    ? `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${model}`
    : process.env.AI_ROUTER_URL;
  const key = direct ? token : process.env.AI_ROUTER_TOKEN;
  if (!url || !key) return null;
  const response = await fetch(url, {
    method: "POST",
    redirect: "error",
    headers: {
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(direct ? modelInput(question) : { question }),
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) return null;
  const data = await response.json();
  if (!direct) return toolName(data?.tool);
  if (data?.success === false) return null;
  return selectedTool(data?.result ?? data);
}

// Only the two public button labels can share an in-flight inference.
// Tool execution and the order snapshot remain specific to each caller.
const pending = new Map<string, Promise<Tool | null>>();
function routeQuestion(question: string) {
  if (question !== "Where is my order?" && question !== "Why is it late?")
    return remoteTool(question);
  const current = pending.get(question);
  if (current) return current;
  const result = remoteTool(question).finally(() => pending.delete(question));
  pending.set(question, result);
  return result;
}

export async function chooseTool(
  question: string,
): Promise<{ tool: Tool | null; model: string }> {
  try {
    const tool = await routeQuestion(question);
    if (tool) return { tool, model: "workers-ai" };
  } catch {
    // A timeout, quota error or malformed response must not block order support.
  }
  const tokens = words(question).filter((t) => vocab.has(t));
  const [best] = classes
    .map((c) => ({
      tool: c.tool,
      score: tokens.reduce(
        (s, t) =>
          s +
          Math.log(((c.freq.get(t) || 0) + 1) / (c.tokens.length + vocab.size)),
        0,
      ),
    }))
    .sort((a, b) => b.score - a.score);
  return {
    tool: tokens.some(
      (t) => !["is", "the", "a", "my", "it", "to", "of"].includes(t),
    )
      ? best.tool
      : null,
    model: "local-bayes",
  };
}
