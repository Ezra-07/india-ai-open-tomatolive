// A small multinomial Naive Bayes router. The model can select a read, never provide facts.
type Tool = "get_order" | "explain_delay";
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
export async function chooseTool(
  question: string,
): Promise<{ tool: Tool | null; model: string }> {
  const url = process.env.AI_ROUTER_URL,
    key = process.env.AI_ROUTER_TOKEN;
  if (url && key)
    try {
      const r = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + key,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ question }),
        signal: AbortSignal.timeout(2600),
      });
      const data: any = await r.json();
      if (r.ok && ["get_order", "explain_delay"].includes(data.tool))
        return { tool: data.tool, model: "workers-ai" };
    } catch {
      /* Fallback keeps support available during quota exhaustion. */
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
