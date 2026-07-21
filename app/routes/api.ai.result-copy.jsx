import { getClaudeClient, CLAUDE_MODEL } from "../utils/claude.server";
import { loadQuizWithValidAnswers, getAllowedItemTitles } from "../utils/quiz-validation.server";
import { rateLimit, getClientIp } from "../utils/rate-limit.server";

// CORS headers for widget access
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export async function loader({ request }) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  return new Response("Method not allowed", { status: 405, headers: corsHeaders });
}

export async function action({ request }) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  const ip = getClientIp(request);
  if (!rateLimit(`result-copy:${ip}`, { max: 30, windowMs: 60 * 60 * 1000 })) {
    return new Response("Too many requests", { status: 429, headers: corsHeaders });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return new Response("Invalid JSON", { status: 400, headers: corsHeaders });
  }

  const { answers, products, quizId, shop } = body;

  // Quiz must exist for this shop; answers must match real quiz content.
  const validated = await loadQuizWithValidAnswers(shop, quizId, answers);
  if (!validated) {
    return new Response("Quiz not found", { status: 404, headers: corsHeaders });
  }

  const { quiz, validAnswers } = validated;

  if (validAnswers.length === 0) {
    return new Response("No valid answers", { status: 400, headers: corsHeaders });
  }

  // Only allow product titles that actually belong to this quiz
  const allowedTitles = getAllowedItemTitles(quiz);
  const validProducts = (Array.isArray(products) ? products : [])
    .slice(0, 8)
    .filter((p) => p && typeof p.title === "string" && allowedTitles.has(p.title))
    .map((p) => ({
      title: p.title,
      price: /^[0-9.,]+$/.test(String(p.price || "")) ? String(p.price) : "",
    }));

  const openai = getClaudeClient();

  const answersText = validAnswers
    .map((a) => `- ${a.question}: ${a.answer}`)
    .join("\n");

  const productsText =
    validProducts.length > 0
      ? `\n\nRecommended products:\n${validProducts.map((p) => `- ${p.title}${p.price ? ` ($${p.price})` : ""}`).join("\n")}`
      : "";

  const prompt = `You are a personalized shopping assistant. A customer just completed a product quiz${quiz.title ? ` called "${quiz.title}"` : ""}.

Their answers:
${answersText}${productsText}

Write a warm, personalized 2-3 sentence result message that:
1. Acknowledges their specific answers
2. Explains why these products are perfect for them
3. Encourages them to explore the recommendations

Be conversational, enthusiastic, and specific to their answers. Do not use generic phrases. Do not include any formatting or markdown.`;

  try {
    const stream = await openai.chat.completions.create({
      model: CLAUDE_MODEL,
      max_completion_tokens: 300,
      stream: true,
      messages: [{ role: "user", content: prompt }],
    });

    const encoder = new TextEncoder();

    const readable = new ReadableStream({
      async start(controller) {
        try {
          for await (const chunk of stream) {
            const text = chunk.choices[0]?.delta?.content;
            if (text) {
              controller.enqueue(
                encoder.encode(`data: ${JSON.stringify({ text })}\n\n`)
              );
            }
          }
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        } catch (err) {
          console.error("[Result Copy] Stream error:", err);
          controller.enqueue(encoder.encode("data: [ERROR]\n\n"));
          controller.close();
        }
      },
    });

    return new Response(readable, {
      headers: {
        ...corsHeaders,
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    });
  } catch (err) {
    console.error("[Result Copy] Error:", err);
    return new Response("Failed to generate result copy", {
      status: 500,
      headers: corsHeaders,
    });
  }
}
